package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/fxamacker/cbor/v2"
)

type virtualAuthenticator struct {
	credID    []byte
	priv      *ecdsa.PrivateKey
	signCount uint32
}

func newVirtualAuthenticator(t *testing.T) *virtualAuthenticator {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	credID := make([]byte, 16)
	if _, err := rand.Read(credID); err != nil {
		t.Fatal(err)
	}
	return &virtualAuthenticator{credID: credID, priv: priv}
}

func pad32(b []byte) []byte {
	out := make([]byte, 32)
	copy(out[32-len(b):], b)
	return out
}

func (v *virtualAuthenticator) makeRegistration(t *testing.T, rpID, origin, challenge string, uv bool) json.RawMessage {
	t.Helper()
	cd, err := json.Marshal(map[string]any{
		"type":        "webauthn.create",
		"challenge":   challenge,
		"origin":      origin,
		"crossOrigin": false,
	})
	if err != nil {
		t.Fatal(err)
	}

	coseKey, err := cbor.Marshal(map[int]any{
		1:  2,
		3:  -7,
		-1: 1,
		-2: pad32(v.priv.PublicKey.X.Bytes()),
		-3: pad32(v.priv.PublicKey.Y.Bytes()),
	})
	if err != nil {
		t.Fatal(err)
	}

	rpHash := sha256.Sum256([]byte(rpID))
	flags := byte(0x01 | 0x40 | 0x08 | 0x10)
	if uv {
		flags |= 0x04
	}
	var authData bytes.Buffer
	authData.Write(rpHash[:])
	authData.WriteByte(flags)
	_ = binary.Write(&authData, binary.BigEndian, v.signCount)
	authData.Write(make([]byte, 16))
	_ = binary.Write(&authData, binary.BigEndian, uint16(len(v.credID)))
	authData.Write(v.credID)
	authData.Write(coseKey)

	attObj, err := cbor.Marshal(map[string]any{
		"fmt":      "none",
		"attStmt":  map[string]any{},
		"authData": authData.Bytes(),
	})
	if err != nil {
		t.Fatal(err)
	}

	idB64 := base64.RawURLEncoding.EncodeToString(v.credID)
	payload, err := json.Marshal(map[string]any{
		"id":    idB64,
		"rawId": idB64,
		"type":  "public-key",
		"response": map[string]any{
			"attestationObject": base64.RawURLEncoding.EncodeToString(attObj),
			"clientDataJSON":    base64.RawURLEncoding.EncodeToString(cd),
			"transports":        []string{"internal"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func (v *virtualAuthenticator) makeAssertion(t *testing.T, rpID, origin, challenge string, uv bool, count uint32) json.RawMessage {
	t.Helper()
	v.signCount = count
	cd, err := json.Marshal(map[string]any{
		"type":        "webauthn.get",
		"challenge":   challenge,
		"origin":      origin,
		"crossOrigin": false,
	})
	if err != nil {
		t.Fatal(err)
	}

	rpHash := sha256.Sum256([]byte(rpID))
	flags := byte(0x01 | 0x08 | 0x10)
	if uv {
		flags |= 0x04
	}
	var authData bytes.Buffer
	authData.Write(rpHash[:])
	authData.WriteByte(flags)
	_ = binary.Write(&authData, binary.BigEndian, v.signCount)

	cdHash := sha256.Sum256(cd)
	signed := append(bytes.Clone(authData.Bytes()), cdHash[:]...)
	digest := sha256.Sum256(signed)
	sig, err := ecdsa.SignASN1(rand.Reader, v.priv, digest[:])
	if err != nil {
		t.Fatal(err)
	}

	idB64 := base64.RawURLEncoding.EncodeToString(v.credID)
	payload, err := json.Marshal(map[string]any{
		"id":    idB64,
		"rawId": idB64,
		"type":  "public-key",
		"response": map[string]any{
			"authenticatorData": base64.RawURLEncoding.EncodeToString(authData.Bytes()),
			"clientDataJSON":    base64.RawURLEncoding.EncodeToString(cd),
			"signature":         base64.RawURLEncoding.EncodeToString(sig),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func TestWebAuthnOriginValidation(t *testing.T) {
	mkReq := func(host string, https bool) *http.Request {
		r := httptest.NewRequest(http.MethodPost, "http://"+host+"/api/passkeys/login/begin", nil)
		r.Host = host
		r.RemoteAddr = "127.0.0.1:50000"
		if https {
			r.Header.Set("X-Forwarded-Proto", "https")
		}
		return r
	}

	if _, _, ok := requestWebAuthnOrigin(mkReq("127.0.0.1:7143", false), "", false); ok {
		t.Fatal("IPv4 loopback must not be a valid WebAuthn RP ID")
	}
	if _, _, ok := requestWebAuthnOrigin(mkReq("[::1]:7143", false), "", false); ok {
		t.Fatal("IPv6 loopback must not be a valid WebAuthn RP ID")
	}
	if _, _, ok := requestWebAuthnOrigin(mkReq("box.tail1234.ts.net", false), "box.tail1234.ts.net", true); ok {
		t.Fatal("plain HTTP ts.net host must be rejected for WebAuthn")
	}
	if _, _, ok := requestWebAuthnOrigin(mkReq("other.tail1234.ts.net", true), "box.tail1234.ts.net", true); ok {
		t.Fatal("mismatched ts.net host must be rejected")
	}

	rpID, origin, ok := requestWebAuthnOrigin(mkReq("localhost:7143", false), "", false)
	if !ok || rpID != "localhost" || origin != "http://localhost:7143" {
		t.Fatalf("localhost HTTP got rpID=%q origin=%q ok=%v", rpID, origin, ok)
	}

	rpID, origin, ok = requestWebAuthnOrigin(mkReq("box.tail1234.ts.net:443", true), "box.tail1234.ts.net", true)
	if !ok || rpID != "box.tail1234.ts.net" || origin != "https://box.tail1234.ts.net" {
		t.Fatalf("ts.net HTTPS got rpID=%q origin=%q ok=%v", rpID, origin, ok)
	}
}

func TestPasskeyLifecycleAndTwoTierStepUp(t *testing.T) {
	s, ts := newTestServer(t)
	s.hub.mu.Lock()
	s.hub.s.tailnet.set(tailnet{self: peer{dns: "box.tail1234.ts.net"}}, nil)
	s.hub.mu.Unlock()

	now := time.Date(2026, 12, 31, 20, 0, 0, 0, time.UTC)
	s.auth.now = func() time.Time { return now }
	s.passkeys.now = func() time.Time { return now }

	const (
		tsHost   = "box.tail1234.ts.net"
		tsOrigin = "https://box.tail1234.ts.net"
	)

	doReq := func(method, path string, body any, cookie *http.Cookie, host string, https bool) (*http.Response, map[string]any) {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rdr = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, ts.URL+path, rdr)
		if err != nil {
			t.Fatal(err)
		}
		req.Host = host
		if https {
			req.Header.Set("X-Forwarded-Proto", "https")
		}
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Citrine", "1")
			if https {
				req.Header.Set("Origin", "https://"+host)
			} else {
				req.Header.Set("Origin", "http://"+host)
			}
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		return resp, out
	}

	// Unauthenticated management routes return 401 auth_required.
	for _, tc := range []struct{ m, p string }{
		{http.MethodGet, "/api/passkeys"},
		{http.MethodPost, "/api/passkeys/register/begin"},
		{http.MethodPost, "/api/passkeys/register/finish"},
		{http.MethodPost, "/api/passkeys/delete"},
	} {
		resp, out := doReq(tc.m, tc.p, map[string]any{}, nil, tsHost, true)
		if resp.StatusCode != http.StatusUnauthorized || out["code"] != "auth_required" {
			t.Fatalf("%s %s unauth got %d %v, want 401 auth_required", tc.m, tc.p, resp.StatusCode, out)
		}
	}

	// Before enrollment: passkeysAvailable=false, login/begin returns 404.
	resp, st := doReq(http.MethodGet, "/api/sudo/status", nil, nil, tsHost, true)
	if resp.StatusCode != http.StatusOK || st["passkeySupported"] != true || st["passkeysAvailable"] != false {
		t.Fatalf("status before enrollment = %d %v", resp.StatusCode, st)
	}
	resp, _ = doReq(http.MethodPost, "/api/passkeys/login/begin", map[string]any{}, nil, tsHost, true)
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("login/begin without passkeys got %d, want 404", resp.StatusCode)
	}

	// Unlock with password to enroll first passkey.
	resp, _ = doReq(http.MethodPost, "/api/sudo/unlock", map[string]string{"password": "secret-pass"}, nil, tsHost, true)
	if resp.StatusCode != http.StatusOK || len(resp.Cookies()) != 1 {
		t.Fatalf("password unlock failed: %d", resp.StatusCode)
	}
	pwCookie := resp.Cookies()[0]

	// Register passkey via full WebAuthn ceremony.
	resp, regBegin := doReq(http.MethodPost, "/api/passkeys/register/begin", map[string]any{}, pwCookie, tsHost, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("register/begin got %d %v", resp.StatusCode, regBegin)
	}
	regChID := regBegin["challengeId"].(string)
	regOpts := regBegin["options"].(map[string]any)["publicKey"].(map[string]any)
	regChallenge := regOpts["challenge"].(string)

	auth := newVirtualAuthenticator(t)
	regCred := auth.makeRegistration(t, tsHost, tsOrigin, regChallenge, true)

	// Another sudo session cannot finish this registration ceremony.
	respOther, _ := doReq(http.MethodPost, "/api/sudo/unlock", map[string]string{"password": "secret-pass"}, nil, tsHost, true)
	otherCookie := respOther.Cookies()[0]
	respWrongSess, _ := doReq(http.MethodPost, "/api/passkeys/register/finish", map[string]any{
		"challengeId": regChID,
		"name":        "Hijack",
		"credential":  regCred,
	}, otherCookie, tsHost, true)
	if respWrongSess.StatusCode != http.StatusBadRequest {
		t.Fatalf("cross-session register/finish got %d, want 400", respWrongSess.StatusCode)
	}

	// Valid registration finish on original session succeeds.
	resp, regDone := doReq(http.MethodPost, "/api/passkeys/register/finish", map[string]any{
		"challengeId": regChID,
		"name":        "MacBook Pro",
		"credential":  regCred,
	}, pwCookie, tsHost, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("register/finish got %d %v", resp.StatusCode, regDone)
	}
	pkObj := regDone["passkey"].(map[string]any)
	pkID := pkObj["id"].(string)
	if pkObj["name"] != "MacBook Pro" || pkObj["rpId"] != tsHost || pkObj["currentOrigin"] != true || pkObj["backedUp"] != true {
		t.Fatalf("unexpected passkey DTO: %v", pkObj)
	}

	// Verify file permissions are 0600.
	info, err := os.Stat(s.passkeys.path)
	if err != nil {
		t.Fatalf("passkeys file missing: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("passkeys file mode = %o, want 0600", mode)
	}

	// Duplicate credential registration is rejected with 409.
	resp, regBegin2 := doReq(http.MethodPost, "/api/passkeys/register/begin", map[string]any{}, pwCookie, tsHost, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("second register/begin got %d", resp.StatusCode)
	}
	dupChID := regBegin2["challengeId"].(string)
	dupChallenge := regBegin2["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	dupCred := auth.makeRegistration(t, tsHost, tsOrigin, dupChallenge, true)
	resp, _ = doReq(http.MethodPost, "/api/passkeys/register/finish", map[string]any{
		"challengeId": dupChID,
		"name":        "Duplicate",
		"credential":  dupCred,
	}, pwCookie, tsHost, true)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("duplicate registration got %d, want 409", resp.StatusCode)
	}

	// Status reports passkeysAvailable=true on tsHost, false on localhost (different RP ID).
	_, st = doReq(http.MethodGet, "/api/sudo/status", nil, nil, tsHost, true)
	if st["passkeysAvailable"] != true {
		t.Fatalf("tsHost status passkeysAvailable = %v, want true", st["passkeysAvailable"])
	}
	_, stLocal := doReq(http.MethodGet, "/api/sudo/status", nil, nil, "localhost:7143", false)
	if stLocal["passkeySupported"] != true || stLocal["passkeysAvailable"] != false {
		t.Fatalf("localhost status = %v, want supported=true available=false", stLocal)
	}

	// Sign in with passkey.
	resp, logBegin := doReq(http.MethodPost, "/api/passkeys/login/begin", map[string]any{}, nil, tsHost, true)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login/begin got %d %v", resp.StatusCode, logBegin)
	}
	logChID := logBegin["challengeId"].(string)
	logChallenge := logBegin["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	assertion := auth.makeAssertion(t, tsHost, tsOrigin, logChallenge, true, 1)

	resp, logDone := doReq(http.MethodPost, "/api/passkeys/login/finish", map[string]any{
		"challengeId": logChID,
		"credential":  assertion,
	}, nil, tsHost, true)
	if resp.StatusCode != http.StatusOK || logDone["authenticated"] != true || logDone["unlocked"] != false || len(resp.Cookies()) != 1 {
		t.Fatalf("login/finish got %d %v cookies=%d", resp.StatusCode, logDone, len(resp.Cookies()))
	}
	pkCookie := resp.Cookies()[0]
	if !pkCookie.HttpOnly || pkCookie.SameSite != http.SameSiteStrictMode || !pkCookie.Secure {
		t.Fatalf("insecure passkey session cookie: %+v", pkCookie)
	}

	// Replay of same challenge must fail.
	respReplay, _ := doReq(http.MethodPost, "/api/passkeys/login/finish", map[string]any{
		"challengeId": logChID,
		"credential":  assertion,
	}, nil, tsHost, true)
	if respReplay.StatusCode != http.StatusUnauthorized {
		t.Fatalf("replayed challenge got %d, want 401", respReplay.StatusCode)
	}

	// Passkey session is authenticated but NOT sudo-unlocked.
	_, stPK := doReq(http.MethodGet, "/api/sudo/status", nil, pkCookie, tsHost, true)
	if stPK["authenticated"] != true || stPK["unlocked"] != false || stPK["sessionExpiresAt"] == nil || stPK["expiresAt"] != nil {
		t.Fatalf("passkey session status = %v", stPK)
	}
	respState, stateBody := doReq(http.MethodGet, "/api/state", nil, pkCookie, tsHost, true)
	if respState.StatusCode != http.StatusOK || stateBody["sudoUnlocked"] != false || stateBody["passkeyCount"] != float64(1) {
		t.Fatalf("passkey /api/state got %d %v", respState.StatusCode, stateBody)
	}

	// Root actions and passkey mutations require sudo step-up (401 sudo_required), NOT logout.
	for _, tc := range []struct {
		p    string
		body any
	}{
		{"/api/storage/scrub", map[string]any{}},
		{"/api/secrets/set", map[string]any{"values": map[string]string{"FOO": "bar"}}},
		{"/api/passkeys/register/begin", map[string]any{}},
		{"/api/passkeys/delete", map[string]string{"id": pkID}},
	} {
		r, o := doReq(http.MethodPost, tc.p, tc.body, pkCookie, tsHost, true)
		if r.StatusCode != http.StatusUnauthorized || o["code"] != "sudo_required" {
			t.Fatalf("passkey %s got %d %v, want 401 sudo_required", tc.p, r.StatusCode, o)
		}
	}

	// Open an SSE stream on the passkey session, then step up with password:
	// the SSE stream MUST remain alive while the session cookie rotates.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	evReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?tab=overview", nil)
	evReq.Host = tsHost
	evReq.Header.Set("X-Forwarded-Proto", "https")
	evReq.AddCookie(pkCookie)
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatal(err)
	}
	defer evResp.Body.Close()
	evReader := bufio.NewReader(evResp.Body)
	if _, err := evReader.ReadString('\n'); err != nil {
		t.Fatalf("SSE initial read: %v", err)
	}
	evDone := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, evReader)
		evDone <- err
	}()

	// Step up to sudo on the passkey session.
	respStep, stepBody := doReq(http.MethodPost, "/api/sudo/unlock", map[string]string{"password": "secret-pass"}, pkCookie, tsHost, true)
	if respStep.StatusCode != http.StatusOK || stepBody["unlocked"] != true || stepBody["authenticated"] != true || len(respStep.Cookies()) != 1 {
		t.Fatalf("step-up unlock got %d %v cookies=%d", respStep.StatusCode, stepBody, len(respStep.Cookies()))
	}
	elevatedCookie := respStep.Cookies()[0]
	if elevatedCookie.Value == pkCookie.Value {
		t.Fatal("step-up unlock did not rotate session cookie token")
	}

	// Verify SSE stream survived step-up.
	select {
	case err := <-evDone:
		t.Fatalf("SSE stream dropped during sudo step-up: %v", err)
	case <-time.After(150 * time.Millisecond):
	}

	// Old passkey cookie is no longer valid after rotation.
	_, stOld := doReq(http.MethodGet, "/api/sudo/status", nil, pkCookie, tsHost, true)
	if stOld["authenticated"] != false {
		t.Fatalf("pre-rotation cookie still valid: %v", stOld)
	}

	// Elevated cookie can now delete the passkey.
	respDel, _ := doReq(http.MethodPost, "/api/passkeys/delete", map[string]string{"id": pkID}, elevatedCookie, tsHost, true)
	if respDel.StatusCode != http.StatusOK {
		t.Fatalf("delete passkey after step-up got %d, want 200", respDel.StatusCode)
	}
	_, stAfterDel := doReq(http.MethodGet, "/api/sudo/status", nil, elevatedCookie, tsHost, true)
	if stAfterDel["passkeysAvailable"] != false {
		t.Fatalf("passkeysAvailable after delete = %v, want false", stAfterDel["passkeysAvailable"])
	}

	// clearSudoOrInvalidate on a passkey-origin session demotes sudo without killing the session.
	s.auth.clearSudoOrInvalidate(elevatedCookie.Value)
	_, stDemoted := doReq(http.MethodGet, "/api/sudo/status", nil, elevatedCookie, tsHost, true)
	if stDemoted["authenticated"] != true || stDemoted["unlocked"] != false {
		t.Fatalf("demoted passkey session status = %v, want authenticated=true unlocked=false", stDemoted)
	}

	// Locking the rotated cookie cancels the SSE stream opened before step-up.
	respLock, _ := doReq(http.MethodPost, "/api/sudo/lock", map[string]any{}, elevatedCookie, tsHost, true)
	if respLock.StatusCode != http.StatusOK {
		t.Fatalf("lock got %d", respLock.StatusCode)
	}
	select {
	case <-evDone:
	case <-time.After(3 * time.Second):
		t.Fatal("SSE stream did not close when rotated session was locked")
	}
}

func TestPasskeySecurityRejections(t *testing.T) {
	s, ts := newTestServer(t)
	s.hub.mu.Lock()
	s.hub.s.tailnet.set(tailnet{self: peer{dns: "box.tail1234.ts.net"}}, nil)
	s.hub.mu.Unlock()

	now := time.Date(2026, 12, 31, 21, 0, 0, 0, time.UTC)
	s.auth.now = func() time.Time { return now }
	s.passkeys.now = func() time.Time { return now }

	const (
		tsHost   = "box.tail1234.ts.net"
		tsOrigin = "https://box.tail1234.ts.net"
	)

	post := func(path string, body any, cookie *http.Cookie) (*http.Response, map[string]any) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, bytes.NewReader(b))
		req.Host = tsHost
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		req.Header.Set("Origin", tsOrigin)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		return resp, out
	}

	// Register one authenticator with initial signCount=5.
	resp, _ := post("/api/sudo/unlock", map[string]string{"password": "secret-pass"}, nil)
	pwCookie := resp.Cookies()[0]
	_, regBegin := post("/api/passkeys/register/begin", map[string]any{}, pwCookie)
	regChID := regBegin["challengeId"].(string)
	regChallenge := regBegin["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)

	auth := newVirtualAuthenticator(t)
	auth.signCount = 5
	regCred := auth.makeRegistration(t, tsHost, tsOrigin, regChallenge, true)
	resp, _ = post("/api/passkeys/register/finish", map[string]any{
		"challengeId": regChID,
		"name":        "YubiKey",
		"credential":  regCred,
	}, pwCookie)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("register failed: %d", resp.StatusCode)
	}

	// 1. Missing UV flag rejected.
	_, b1 := post("/api/passkeys/login/begin", map[string]any{}, nil)
	ch1 := b1["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	r1, _ := post("/api/passkeys/login/finish", map[string]any{
		"challengeId": b1["challengeId"].(string),
		"credential":  auth.makeAssertion(t, tsHost, tsOrigin, ch1, false, 6),
	}, nil)
	if r1.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing UV got %d, want 401", r1.StatusCode)
	}

	// 2. Wrong origin in clientDataJSON rejected.
	_, b2 := post("/api/passkeys/login/begin", map[string]any{}, nil)
	ch2 := b2["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	r2, _ := post("/api/passkeys/login/finish", map[string]any{
		"challengeId": b2["challengeId"].(string),
		"credential":  auth.makeAssertion(t, tsHost, "https://evil.example", ch2, true, 6),
	}, nil)
	if r2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong origin got %d, want 401", r2.StatusCode)
	}

	// 3. Cloned signCount (3 < stored 5) rejected — also triggers 3rd failure backoff.
	_, b3 := post("/api/passkeys/login/begin", map[string]any{}, nil)
	ch3 := b3["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	r3, _ := post("/api/passkeys/login/finish", map[string]any{
		"challengeId": b3["challengeId"].(string),
		"credential":  auth.makeAssertion(t, tsHost, tsOrigin, ch3, true, 3),
	}, nil)
	if r3.StatusCode != http.StatusUnauthorized {
		t.Fatalf("cloned signCount got %d, want 401", r3.StatusCode)
	}

	// 4. Rate-limit backoff blocks 4th attempt with 429 + Retry-After.
	r4, _ := post("/api/passkeys/login/begin", map[string]any{}, nil)
	if r4.StatusCode != http.StatusTooManyRequests || r4.Header.Get("Retry-After") == "" {
		t.Fatalf("backoff login/begin got %d Retry-After=%q, want 429", r4.StatusCode, r4.Header.Get("Retry-After"))
	}

	// 5. Expired ceremony rejected after advancing clock past ceremonyTTL.
	now = now.Add(10 * time.Second)
	_, b5 := post("/api/passkeys/login/begin", map[string]any{}, nil)
	ch5 := b5["options"].(map[string]any)["publicKey"].(map[string]any)["challenge"].(string)
	now = now.Add(ceremonyTTL + time.Second)
	r5, _ := post("/api/passkeys/login/finish", map[string]any{
		"challengeId": b5["challengeId"].(string),
		"credential":  auth.makeAssertion(t, tsHost, tsOrigin, ch5, true, 7),
	}, nil)
	if r5.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired ceremony got %d, want 401", r5.StatusCode)
	}
}

func TestPasskeyStoreLoadsFromDiskAcrossInstances(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "passkeys.json")
	store1 := newPasskeyStore(path)
	auth := newVirtualAuthenticator(t)

	chID, creation, err := store1.beginRegistration("localhost", "http://localhost:7143", "tok1", "citrine", "box")
	if err != nil {
		t.Fatal(err)
	}
	regCred := auth.makeRegistration(t, "localhost", "http://localhost:7143", creation.Response.Challenge.String(), true)
	dto, err := store1.finishRegistration("localhost", "http://localhost:7143", "tok1", chID, "  Dev\x1b[31m Key  ", "citrine", "box", regCred)
	if err != nil {
		t.Fatal(err)
	}
	if dto.Name != "Dev Key" {
		t.Fatalf("sanitized name = %q, want %q", dto.Name, "Dev Key")
	}

	// Fresh store instance reads persisted credential and completes login.
	store2 := newPasskeyStore(path)
	if !store2.hasForRPID("localhost") || store2.count() != 1 {
		t.Fatalf("store2 did not load persisted passkey")
	}
	lChID, assertionOpts, err := store2.beginLogin("localhost", "http://localhost:7143", "citrine", "box")
	if err != nil {
		t.Fatal(err)
	}
	assertion := auth.makeAssertion(t, "localhost", "http://localhost:7143", assertionOpts.Response.Challenge.String(), true, 0)
	if err := store2.finishLogin("localhost", "http://localhost:7143", lChID, "citrine", "box", assertion); err != nil {
		t.Fatalf("store2 finishLogin failed: %v", err)
	}
	list, err := store2.list("localhost")
	if err != nil || len(list) != 1 || list[0].LastUsedAt == nil {
		t.Fatalf("store2 list after login = %+v err=%v", list, err)
	}
}

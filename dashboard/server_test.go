package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func newTestServer(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	s := newServer(config{
		"USER_UID":     "1001",
		"POOL_LABEL":   "citrine-data",
		"POOL_MOUNT":   "/var/mnt/data",
		"BACKUP_LABEL": "CITRINE-BK",
		"BACKUP_MOUNT": "/var/mnt/backup",
		"SHIELD":       "yes",
		"IMAGE":        "ghcr.io/chancearthur/citrine:latest",
	})
	s.hub.disablePoll = true
	s.hub.s.sudo = sudoAsks
	s.passkeys = newPasskeyStore(filepath.Join(t.TempDir(), "passkeys.json"))
	s.auth.verify = func(pw []byte) error {
		if string(pw) == "secret-pass" {
			return nil
		}
		return errors.New("incorrect password")
	}
	ts := httptest.NewServer(s.handler())
	t.Cleanup(ts.Close)
	return s, ts
}

func unlockTestSession(t *testing.T, ts *httptest.Server) *http.Cookie {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/unlock", strings.NewReader(`{"password":"secret-pass"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Citrine", "1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	cookies := resp.Cookies()
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("unlock helper got status %d cookies=%d", resp.StatusCode, len(cookies))
	}
	return cookies[0]
}

func TestCSRFAndSecurityHeaders(t *testing.T) {
	_, ts := newTestServer(t)

	resp, err := http.Get(ts.URL + "/api/sudo/status")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	for _, h := range []string{
		"X-Content-Type-Options",
		"X-Frame-Options",
		"Referrer-Policy",
		"Content-Security-Policy",
		"Cross-Origin-Opener-Policy",
		"Cross-Origin-Resource-Policy",
	} {
		if resp.Header.Get(h) == "" {
			t.Errorf("missing security header %s", h)
		}
	}
	csp := resp.Header.Get("Content-Security-Policy")
	if strings.Contains(csp, "ws:") || strings.Contains(csp, "wss:") {
		t.Errorf("CSP still allows broad ws:/wss:: %q", csp)
	}
	for _, want := range []string{"connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP missing %q: %q", want, csp)
		}
	}
	if resp.Header.Get("Strict-Transport-Security") != "" {
		t.Errorf("plain HTTP response unexpectedly set HSTS: %q", resp.Header.Get("Strict-Transport-Security"))
	}

	reqHTTPS, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/sudo/status", nil)
	reqHTTPS.Header.Set("X-Forwarded-Proto", "https")
	respHTTPS, err := http.DefaultClient.Do(reqHTTPS)
	if err != nil {
		t.Fatal(err)
	}
	respHTTPS.Body.Close()
	if respHTTPS.Header.Get("Strict-Transport-Security") == "" {
		t.Error("HTTPS response missing HSTS header")
	}

	for _, method := range []string{http.MethodGet, http.MethodHead} {
		req, _ := http.NewRequest(method, ts.URL+"/api/sudo/status", nil)
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("cross-site %s /api/sudo/status got %d, want 403", method, resp.StatusCode)
		}
	}

	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("missing X-Citrine got %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	req.Header.Set("X-Citrine", "1")
	req.Header.Set("Origin", "https://evil.example")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin POST got %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	req.Header.Set("X-Citrine", "1")
	req.Header.Set("Origin", "https://"+strings.TrimPrefix(ts.URL, "http://"))
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("origin scheme mismatch (https on http) got %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	req.Header.Set("X-Citrine", "1")
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("Origin", ts.URL)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("origin scheme mismatch (http on https) got %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	req.Header.Set("X-Citrine", "1")
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site Sec-Fetch-Site got %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	req.Header.Set("X-Citrine", "1")
	req.Header.Set("Origin", ts.URL)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("valid same-origin POST got %d, want 200", resp.StatusCode)
	}
}

func TestHostAllowlistProxyTrustAndStartupGuards(t *testing.T) {
	s, _ := newTestServer(t)
	h := s.handler()

	doHost := func(host, remote string, hdrs map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://"+host+"/api/sudo/status", nil)
		req.Host = host
		req.RemoteAddr = remote
		for k, v := range hdrs {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	for _, okHost := range []string{"127.0.0.1:7143", "localhost:7143", "[::1]:7143", "box.tail1234.ts.net", "box.tail1234.ts.net:443"} {
		if rec := doHost(okHost, "127.0.0.1:50000", nil); rec.Code != http.StatusOK {
			t.Errorf("allowed host %q got %d, want 200", okHost, rec.Code)
		}
	}
	for _, badHost := range []string{"evil.example", "rebind.attacker.net:7143", "192.168.1.5:7143", "foo.ts.net"} {
		if rec := doHost(badHost, "127.0.0.1:50000", nil); rec.Code != http.StatusMisdirectedRequest {
			t.Errorf("rejected host %q got %d, want 421", badHost, rec.Code)
		}
	}

	s.hub.mu.Lock()
	s.hub.s.tailnet.set(tailnet{self: peer{dns: "citrine.tail999.ts.net"}}, nil)
	s.hub.mu.Unlock()

	if rec := doHost("citrine.tail999.ts.net", "127.0.0.1:50000", nil); rec.Code != http.StatusOK {
		t.Fatalf("configured tailscale DNS got %d, want 200", rec.Code)
	}
	if rec := doHost("other.tail999.ts.net", "127.0.0.1:50000", nil); rec.Code != http.StatusMisdirectedRequest {
		t.Fatalf("other tailscale host got %d, want 421", rec.Code)
	}

	nonLoop := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7143/api/state", nil)
	nonLoop.RemoteAddr = "192.0.2.10:12345"
	nonLoop.Header.Set("X-Forwarded-Proto", "https")
	nonLoop.Header.Set("Tailscale-User-Login", "spoof@example.com")
	if isSecureRequest(nonLoop) {
		t.Fatal("isSecureRequest trusted X-Forwarded-Proto from non-loopback RemoteAddr")
	}
	if tailscaleUser(nonLoop) != nil {
		t.Fatal("tailscaleUser trusted Tailscale-User-Login from non-loopback RemoteAddr")
	}

	loop := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7143/api/state", nil)
	loop.RemoteAddr = "[::1]:12345"
	loop.Header.Set("X-Forwarded-Proto", "https")
	loop.Header.Set("Tailscale-User-Login", "owner@example.com")
	if !isSecureRequest(loop) {
		t.Fatal("isSecureRequest ignored X-Forwarded-Proto from ::1")
	}
	if u := tailscaleUser(loop); u == nil || u.Login != "owner@example.com" {
		t.Fatalf("tailscaleUser from ::1 = %+v", u)
	}

	oldSetup, oldFirst := setupTag, firstBootTag
	t.Cleanup(func() { setupTag, firstBootTag = oldSetup, oldFirst })
	tmp := t.TempDir()
	setupTag = filepath.Join(tmp, "setup.done")
	firstBootTag = filepath.Join(tmp, "first-boot.done")

	if err := checkServerStart("127.0.0.1:7143"); err == nil {
		t.Fatal("checkServerStart succeeded while setupPending() is true")
	}
	if err := os.WriteFile(setupTag, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, badAddr := range []string{":7143", "0.0.0.0:7143", "[::]:7143", "192.168.1.2:7143"} {
		if err := checkServerStart(badAddr); err == nil {
			t.Errorf("checkServerStart allowed non-loopback %q", badAddr)
		}
	}
	for _, goodAddr := range []string{"127.0.0.1:7143", "[::1]:7143", "localhost:7143"} {
		if err := checkServerStart(goodAddr); err != nil {
			t.Errorf("checkServerStart rejected loopback %q: %v", goodAddr, err)
		}
	}
}

func TestAuthGateAndSudoModes(t *testing.T) {
	s, ts := newTestServer(t)

	checkUnauth := func(method, path string) {
		t.Helper()
		var body io.Reader
		if method == http.MethodPost {
			body = strings.NewReader("{}")
		}
		req, _ := http.NewRequest(method, ts.URL+path, body)
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Citrine", "1")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]string
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized || out["code"] != "auth_required" {
			t.Fatalf("%s %s unauth got %d %v, want 401 auth_required", method, path, resp.StatusCode, out)
		}
	}

	for _, tc := range []struct{ m, p string }{
		{http.MethodGet, "/api/state"},
		{http.MethodGet, "/api/events"},
		{http.MethodGet, "/api/system/versions"},
		{http.MethodGet, "/api/secrets"},
		{http.MethodGet, "/api/logs/sources"},
		{http.MethodGet, "/api/logs/stream"},
		{http.MethodGet, "/api/terminal/ws?kind=host"},
		{http.MethodPost, "/api/refresh"},
		{http.MethodPost, "/api/containers/action"},
		{http.MethodPost, "/api/containers/check"},
		{http.MethodPost, "/api/apps/preview"},
		{http.MethodPost, "/api/apps/install"},
		{http.MethodPost, "/api/services/action"},
		{http.MethodPost, "/api/storage/scrub"},
	} {
		checkUnauth(tc.m, tc.p)
	}

	getStatus := func(c *http.Cookie) map[string]any {
		req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/sudo/status", nil)
		if c != nil {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var st map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&st)
		resp.Body.Close()
		return st
	}

	postUnlock := func(pw string) *http.Response {
		body, _ := json.Marshal(map[string]string{"password": pw})
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/unlock", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	s.hub.mu.Lock()
	s.hub.s.sudo = sudoUnknown
	s.hub.mu.Unlock()
	if st := getStatus(nil); st["mode"] != "unknown" || st["unlocked"] != false || st["authenticated"] != false {
		t.Fatalf("sudoUnknown status = %v", st)
	}
	checkUnauth(http.MethodGet, "/api/state")
	if resp := postUnlock("secret-pass"); resp.StatusCode != http.StatusServiceUnavailable {
		resp.Body.Close()
		t.Fatalf("unlock on sudoUnknown got %d, want 503", resp.StatusCode)
	} else {
		resp.Body.Close()
	}

	s.hub.mu.Lock()
	s.hub.s.sudo = sudoAbsent
	s.hub.mu.Unlock()
	if st := getStatus(nil); st["mode"] != "absent" || st["unlocked"] != false || st["authenticated"] != false {
		t.Fatalf("sudoAbsent status = %v", st)
	}
	checkUnauth(http.MethodGet, "/api/state")
	if resp := postUnlock("secret-pass"); resp.StatusCode != http.StatusForbidden {
		resp.Body.Close()
		t.Fatalf("unlock on sudoAbsent got %d, want 403", resp.StatusCode)
	} else {
		resp.Body.Close()
	}

	verifyCalls := 0
	s.auth.verify = func(pw []byte) error {
		verifyCalls++
		return errors.New("should not run in sudoFree")
	}
	s.hub.mu.Lock()
	s.hub.s.sudo = sudoFree
	s.hub.mu.Unlock()
	if st := getStatus(nil); st["mode"] != "free" || st["unlocked"] != true || st["authenticated"] != true {
		t.Fatalf("sudoFree status = %v", st)
	}
	resp := postUnlock("anything")
	var freeUnlock map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&freeUnlock)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || freeUnlock["authenticated"] != true || verifyCalls != 0 {
		t.Fatalf("sudoFree unlock got %d %v verifyCalls=%d", resp.StatusCode, freeUnlock, verifyCalls)
	}
	s.auth.mu.Lock()
	nEntries := len(s.auth.entries)
	s.auth.mu.Unlock()
	if nEntries != 0 {
		t.Fatalf("sudoFree unlock stored %d entries, want 0", nEntries)
	}
}

func TestSudoUnlockSessionIsolationAndExpiry(t *testing.T) {
	s, ts := newTestServer(t)
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	s.auth.now = func() time.Time { return now }

	post := func(path, body string, cookie *http.Cookie, extraHeaders map[string]string) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		for k, v := range extraHeaders {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	resp := post("/api/storage/scrub", "{}", nil, nil)
	var errBody map[string]string
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized || errBody["code"] != "auth_required" {
		t.Fatalf("unauthenticated root action got %d %v, want 401 auth_required", resp.StatusCode, errBody)
	}

	resp = post("/api/sudo/unlock", `{"password":"wrong"}`, nil, nil)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong password got %d, want 401", resp.StatusCode)
	}

	resp = post("/api/sudo/unlock", `{"password":"secret-pass"}`, nil, map[string]string{"Tailscale-User-Login": "alice@example.com"})
	var unlockBody map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&unlockBody)
	cookies := resp.Cookies()
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || len(cookies) != 1 || unlockBody["authenticated"] != true || unlockBody["unlocked"] != true {
		t.Fatalf("unlock got status %d cookies=%d body=%v", resp.StatusCode, len(cookies), unlockBody)
	}
	c := cookies[0]
	if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || !c.Secure {
		t.Fatalf("insecure cookie flags: %+v", c)
	}

	reqA, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/sudo/status", nil)
	reqA.AddCookie(c)
	respA, _ := http.DefaultClient.Do(reqA)
	var stA map[string]any
	_ = json.NewDecoder(respA.Body).Decode(&stA)
	respA.Body.Close()
	if stA["unlocked"] != true || stA["authenticated"] != true {
		t.Fatalf("session A status = %v, want unlocked+authenticated", stA)
	}

	respB, _ := http.Get(ts.URL + "/api/sudo/status")
	var stB map[string]any
	_ = json.NewDecoder(respB.Body).Decode(&stB)
	respB.Body.Close()
	if stB["unlocked"] != false || stB["authenticated"] != false {
		t.Fatalf("session B status = %v, want locked", stB)
	}

	now = now.Add(sudoIdleTTL + time.Second)
	reqA2, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/sudo/status", nil)
	reqA2.AddCookie(c)
	respA2, _ := http.DefaultClient.Do(reqA2)
	var stA2 map[string]any
	_ = json.NewDecoder(respA2.Body).Decode(&stA2)
	respA2.Body.Close()
	if stA2["unlocked"] != false || stA2["authenticated"] != false {
		t.Fatalf("expired session A still unlocked: %v", stA2)
	}
}

func TestSudoUnlockHardeningReaperAndZeroing(t *testing.T) {
	s, ts := newTestServer(t)
	var clockMu sync.Mutex
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	s.auth.now = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	advance := func(d time.Duration) {
		clockMu.Lock()
		now = now.Add(d)
		clockMu.Unlock()
	}

	postUnlock := func(pw string) *http.Response {
		body, _ := json.Marshal(map[string]string{"password": pw})
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/unlock", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	resp := postUnlock(strings.Repeat("a", maxPasswordBytes+1))
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("overlong password got %d, want 400", resp.StatusCode)
	}

	for i := 0; i < 3; i++ {
		r := postUnlock("bad")
		r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("fail #%d got %d, want 401", i+1, r.StatusCode)
		}
	}
	r4 := postUnlock("secret-pass")
	retryAfter := r4.Header.Get("Retry-After")
	r4.Body.Close()
	if r4.StatusCode != http.StatusTooManyRequests || retryAfter == "" {
		t.Fatalf("4th attempt during backoff got %d Retry-After=%q, want 429", r4.StatusCode, retryAfter)
	}

	advance(3 * time.Second)
	rOK := postUnlock("secret-pass")
	rOK.Body.Close()
	if rOK.StatusCode != http.StatusOK {
		t.Fatalf("unlock after backoff got %d, want 200", rOK.StatusCode)
	}

	release := make(chan struct{})
	started := make(chan struct{}, verifyConcurrency)
	s.auth.verify = func(pw []byte) error {
		started <- struct{}{}
		<-release
		return nil
	}
	var wg sync.WaitGroup
	for i := 0; i < verifyConcurrency; i++ {
		wg.Go(func() {
			r := postUnlock("secret-pass")
			r.Body.Close()
		})
		<-started
	}
	rConc := postUnlock("secret-pass")
	rConc.Body.Close()
	close(release)
	wg.Wait()
	if rConc.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("concurrent verify overflow got %d, want 429", rConc.StatusCode)
	}

	s.auth.verify = func(pw []byte) error { return nil }
	s.auth.closeAll()
	var keptBuf []byte
	var firstCtx context.Context
	for i := 0; i < maxAuthEntries+4; i++ {
		advance(time.Second)
		r := postUnlock("secret-pass")
		r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("entry #%d unlock got %d", i, r.StatusCode)
		}
		if i == 0 {
			s.auth.mu.Lock()
			for _, e := range s.auth.entries {
				keptBuf = e.password
				firstCtx = e.ctx
			}
			s.auth.mu.Unlock()
		}
	}
	s.auth.mu.Lock()
	count := len(s.auth.entries)
	s.auth.mu.Unlock()
	if count != maxAuthEntries {
		t.Fatalf("authStore.entries len = %d, want %d", count, maxAuthEntries)
	}
	for _, b := range keptBuf {
		if b != 0 {
			t.Fatalf("evicted password buffer was not zeroed: %v", keptBuf)
		}
	}
	if firstCtx.Err() == nil {
		t.Fatal("evicted session context was not cancelled")
	}

	reaperCtx, stopReaper := context.WithCancel(context.Background())
	defer stopReaper()
	go s.auth.runReaper(reaperCtx, 10*time.Millisecond)

	s.auth.mu.Lock()
	var anyCtx context.Context
	var anyBuf []byte
	for _, e := range s.auth.entries {
		anyCtx = e.ctx
		anyBuf = e.password
		break
	}
	s.auth.mu.Unlock()

	advance(sudoIdleTTL + time.Minute)
	select {
	case <-anyCtx.Done():
	case <-time.After(time.Second):
		t.Fatal("reaper did not evict and cancel expired session")
	}
	stopReaper()
	for _, b := range anyBuf {
		if b != 0 {
			t.Fatalf("reaped password buffer not zeroed: %v", anyBuf)
		}
	}
}

func TestSessionLockCancelsActiveStreams(t *testing.T) {
	s, ts := newTestServer(t)
	s.logCmd = func(ctx context.Context, _ query) *exec.Cmd {
		return exec.CommandContext(ctx, "/bin/sleep", "30")
	}
	c := unlockTestSession(t, ts)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// 1. Open SSE /api/events
	evReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?tab=overview", nil)
	evReq.AddCookie(c)
	evResp, err := http.DefaultClient.Do(evReq)
	if err != nil {
		t.Fatal(err)
	}
	defer evResp.Body.Close()
	evReader := bufio.NewReader(evResp.Body)
	if _, err := evReader.ReadString('\n'); err != nil {
		t.Fatalf("events initial read: %v", err)
	}
	evDone := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, evReader)
		evDone <- err
	}()

	// 2. Open /api/logs/stream
	logReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/logs/stream", nil)
	logReq.AddCookie(c)
	logResp, err := http.DefaultClient.Do(logReq)
	if err != nil {
		t.Fatal(err)
	}
	defer logResp.Body.Close()
	logReader := bufio.NewReader(logResp.Body)
	if _, err := logReader.ReadString('\n'); err != nil {
		t.Fatalf("logs initial read: %v", err)
	}
	logDone := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, logReader)
		logDone <- err
	}()

	// 3. Open PTY /api/terminal/ws
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws?kind=host&cols=80&rows=24"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Origin": {ts.URL},
			"Cookie": {c.String()},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	wsDone := make(chan error, 1)
	go func() {
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				wsDone <- err
				return
			}
		}
	}()

	// Lock the session -> all three must close promptly.
	lockReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/sudo/lock", strings.NewReader("{}"))
	lockReq.Header.Set("Content-Type", "application/json")
	lockReq.Header.Set("X-Citrine", "1")
	lockReq.AddCookie(c)
	lockResp, err := http.DefaultClient.Do(lockReq)
	if err != nil {
		t.Fatal(err)
	}
	var lockBody map[string]any
	_ = json.NewDecoder(lockResp.Body).Decode(&lockBody)
	lockResp.Body.Close()
	if lockResp.StatusCode != http.StatusOK || lockBody["unlocked"] != false || lockBody["authenticated"] != false {
		t.Fatalf("lock response = %d %v", lockResp.StatusCode, lockBody)
	}

	for name, ch := range map[string]chan error{"events": evDone, "logs": logDone, "pty": wsDone} {
		select {
		case <-ch:
		case <-time.After(3 * time.Second):
			t.Fatalf("%s stream did not terminate promptly after /api/sudo/lock", name)
		}
	}
}

func TestActionValidationsAndNetworkDashboardRoute(t *testing.T) {
	s, ts := newTestServer(t)
	s.hub.s.sudo = sudoFree
	s.hub.s.disks.set([]disk{
		{name: "nvme0n1", system: true, role: "system"},
		{name: "sdb", role: "blank"},
	}, nil)
	s.hub.s.serve.set([]route{{port: "443", target: "http://127.0.0.1:7143"}}, nil)
	s.hub.s.units.set(unitSet{
		units: map[string]unit{
			"bad.timer": {id: "bad.timer", triggers: "--root=/tmp.service"},
		},
	}, nil)

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/state?tab=network", nil)
	req.Header.Set("Tailscale-User-Login", "owner@example.com")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var st struct {
		Network       *networkDTO       `json:"network"`
		TailscaleUser *tailscaleUserDTO `json:"tailscaleUser"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&st); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if st.Network == nil || len(st.Network.Routes) != 1 || st.Network.Routes[0].ServedBy != "Citrine dashboard" {
		t.Fatalf("network routes = %+v", st.Network)
	}
	if st.TailscaleUser == nil || st.TailscaleUser.Login != "owner@example.com" {
		t.Fatalf("tailscale user = %+v", st.TailscaleUser)
	}

	post := func(path, body string) int {
		r, _ := http.NewRequest(http.MethodPost, ts.URL+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Citrine", "1")
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}

	cases := []struct {
		name string
		path string
		body string
		want int
	}{
		{"adopt wrong confirm", "/api/storage/adopt", `{"disk":"sdb","confirm":"wrong"}`, http.StatusBadRequest},
		{"adopt system disk", "/api/storage/adopt", `{"disk":"nvme0n1","confirm":"nvme0n1"}`, http.StatusBadRequest},
		{"restore wrong confirm", "/api/backups/restore", `{"source":"r2","confirm":"no"}`, http.StatusBadRequest},
		{"restore bad source", "/api/backups/restore", `{"source":"usb","confirm":"restore"}`, http.StatusBadRequest},
		{"poweroff wrong confirm", "/api/system/poweroff", `{"confirm":"yes"}`, http.StatusBadRequest},
		{"rebase bad tag", "/api/system/rebase", `{"tag":"../evil;id"}`, http.StatusBadRequest},
		{"service bad unit", "/api/services/action", `{"unit":"--help","action":"start"}`, http.StatusBadRequest},
		{"service leading hyphen unit", "/api/services/action", `{"unit":"-evil.service","action":"start"}`, http.StatusBadRequest},
		{"service timer bad trigger", "/api/services/action", `{"unit":"bad.timer","action":"start"}`, http.StatusBadRequest},
		{"service unknown unit", "/api/services/action", `{"unit":"nope.service","action":"start"}`, http.StatusNotFound},
		{"secret bad key", "/api/secrets/set", `{"values":{"bad-key":"1"}}`, http.StatusBadRequest},
		{"secret multiline", "/api/secrets/set", `{"values":{"GOOD_KEY":"a\nb"}}`, http.StatusBadRequest},
		{"secret unset bad key", "/api/secrets/unset", `{"name":"../x"}`, http.StatusBadRequest},
		{"container unknown", "/api/containers/action", `{"name":"ghost","action":"restart"}`, http.StatusNotFound},
	}
	for _, tc := range cases {
		if got := post(tc.path, tc.body); got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}

	if !unitNameRe.MatchString("-.mount") {
		t.Error("unitNameRe should allow -.mount")
	}
	if unitNameRe.MatchString("--help.service") || unitNameRe.MatchString("-foo.service") {
		t.Error("unitNameRe should reject leading-hyphen service names")
	}

	resp, _ = http.Get(ts.URL + "/api/logs/stream?unit=--help.service")
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("logs bad unit got %d, want 400", resp.StatusCode)
	}
}

func TestAppPreviewAndInstallDigestPinning(t *testing.T) {
	s, ts := newTestServer(t)
	c := unlockTestSession(t, ts)

	digest := "sha256:" + strings.Repeat("a", 64)
	resolvedRef := "ghcr.io/me/demo@" + digest

	showStarted := make(chan struct{}, 1)
	showRelease := make(chan struct{})
	var blockShow atomic.Bool
	var truncateShow atomic.Bool

	s.appShow = func(ctx context.Context, image string) ([]byte, bool, error) {
		if blockShow.Load() {
			showStarted <- struct{}{}
			select {
			case <-showRelease:
			case <-ctx.Done():
				return nil, false, ctx.Err()
			}
		}
		if truncateShow.Load() {
			return []byte("demo, from " + image), true, nil
		}
		out := "demo, from " + image + "\n" +
			"  resolved:      " + resolvedRef + "\n" +
			"  units:         demo.container\n\n" +
			"[Unit]\nDescription=Demo\n\n[Container]\nImage=ghcr.io/me/demo:v1\n"
		return []byte(out), false, nil
	}

	post := func(path string, payload any) (*http.Response, map[string]any) {
		b, _ := json.Marshal(payload)
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		req.AddCookie(c)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		return resp, out
	}

	resp, out := post("/api/apps/preview", map[string]string{"line": "ghcr.io/me/demo:latest --join web,db --env demo.env"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("preview got %d %v", resp.StatusCode, out)
	}
	if out["name"] != "demo" || out["image"] != "ghcr.io/me/demo:latest" || out["resolved"] != resolvedRef || out["join"] != "web,db" || out["env"] != "demo.env" {
		t.Fatalf("unexpected preview fields: %v", out)
	}
	if !strings.Contains(out["units"].(string), "[Container]\nImage=ghcr.io/me/demo:v1") {
		t.Fatalf("preview units missing full unit text: %q", out["units"])
	}
	if !strings.Contains(out["summary"].(string), "joins:         web,db") {
		t.Fatalf("preview summary missing joins: %q", out["summary"])
	}

	blockShow.Store(true)
	var wg sync.WaitGroup
	wg.Go(func() {
		r, _ := post("/api/apps/preview", map[string]string{"line": "ghcr.io/me/demo:latest"})
		if r.StatusCode != http.StatusOK {
			t.Errorf("first preview got %d", r.StatusCode)
		}
	})
	<-showStarted
	rBusy, _ := post("/api/apps/preview", map[string]string{"line": "ghcr.io/me/demo:latest"})
	close(showRelease)
	wg.Wait()
	blockShow.Store(false)
	if rBusy.StatusCode != http.StatusConflict {
		t.Fatalf("concurrent preview got %d, want 409", rBusy.StatusCode)
	}

	truncateShow.Store(true)
	rTrunc, _ := post("/api/apps/preview", map[string]string{"line": "ghcr.io/me/demo:latest"})
	truncateShow.Store(false)
	if rTrunc.StatusCode != http.StatusBadRequest {
		t.Fatalf("truncated preview got %d, want 400", rTrunc.StatusCode)
	}

	// Install validations (no parseAppLine round-trip, digest pinning required)
	badInstalls := []map[string]string{
		{"image": "ghcr.io/me/demo:latest"},
		{"image": "ghcr.io/me/demo:latest", "resolved": "ghcr.io/me/demo:v1"},
		{"image": "ghcr.io/me/demo:latest", "resolved": "ghcr.io/evil/demo@" + digest},
		{"image": "ghcr.io/me/demo:latest", "resolved": resolvedRef, "join": "--bad"},
		{"image": "ghcr.io/me/demo:latest", "resolved": resolvedRef, "env": "../etc/passwd"},
	}
	for _, body := range badInstalls {
		r, o := post("/api/apps/install", body)
		if r.StatusCode != http.StatusBadRequest {
			t.Errorf("bad install %v got %d %v, want 400", body, r.StatusCode, o)
		}
	}

	if normalizeImageRepo("nginx:latest") != normalizeImageRepo("docker.io/library/nginx@"+digest) {
		t.Fatal("normalizeImageRepo failed Docker Hub official image match")
	}

	// Valid digest-pinned install launches root task with structured args
	s.hub.mu.Lock()
	s.hub.s.sudo = sudoFree
	s.hub.mu.Unlock()
	rInstall, outInstall := post("/api/apps/install", map[string]string{
		"image":    "ghcr.io/me/demo:latest",
		"resolved": resolvedRef,
		"join":     "web,db",
		"env":      "demo.env",
	})
	if rInstall.StatusCode != http.StatusAccepted {
		t.Fatalf("valid install got %d %v, want 202", rInstall.StatusCode, outInstall)
	}
	s.hub.mu.RLock()
	var lastArgv []string
	if len(s.hub.tasks) > 0 {
		lastArgv = s.hub.tasks[len(s.hub.tasks)-1].spec.argv
	}
	s.hub.mu.RUnlock()
	joined := strings.Join(lastArgv, " ")
	for _, want := range []string{"install", resolvedRef, "--join web,db", "--env demo.env", "--yes"} {
		if !strings.Contains(joined, want) {
			t.Errorf("install argv missing %q: %q", want, joined)
		}
	}
}

func TestRateLimitsSingleFlightAndCaps(t *testing.T) {
	s, ts := newTestServer(t)
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	c := unlockTestSession(t, ts)

	// HEAD rejected on SSE endpoints
	for _, p := range []string{"/api/events", "/api/logs/stream"} {
		req, _ := http.NewRequest(http.MethodHead, ts.URL+p, nil)
		req.AddCookie(c)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Fatalf("HEAD %s got %d, want 405", p, resp.StatusCode)
		}
	}

	// POST /api/refresh rate-limited
	postRefresh := func() *http.Response {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/refresh", strings.NewReader(`{"tab":"overview"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Citrine", "1")
		req.AddCookie(c)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	r1 := postRefresh()
	r1.Body.Close()
	if r1.StatusCode != http.StatusOK {
		t.Fatalf("first refresh got %d, want 200", r1.StatusCode)
	}
	r2 := postRefresh()
	ra := r2.Header.Get("Retry-After")
	r2.Body.Close()
	if r2.StatusCode != http.StatusTooManyRequests || ra == "" {
		t.Fatalf("second refresh got %d Retry-After=%q, want 429", r2.StatusCode, ra)
	}
	now = now.Add(refreshCooldown)
	r3 := postRefresh()
	r3.Body.Close()
	if r3.StatusCode != http.StatusOK {
		t.Fatalf("refresh after cooldown got %d, want 200", r3.StatusCode)
	}

	// GET /api/system/versions single-flight
	var verCalls atomic.Int32
	verGate := make(chan struct{})
	verEntered := make(chan struct{}, 1)
	s.versionsRunner = func(ctx context.Context, repo string) ([]string, error) {
		if verCalls.Add(1) == 1 {
			verEntered <- struct{}{}
		}
		<-verGate
		return []string{"26.12.29.1000"}, nil
	}
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Go(func() {
			req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/system/versions", nil)
			req.AddCookie(c)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Error(err)
				return
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Errorf("versions got %d", resp.StatusCode)
			}
		})
	}
	<-verEntered
	time.Sleep(30 * time.Millisecond)
	close(verGate)
	wg.Wait()
	if got := verCalls.Load(); got != 1 {
		t.Fatalf("versionsRunner called %d times for 4 concurrent requests, want 1", got)
	}

	// GET /api/secrets short TTL cache + single-flight
	var secCalls atomic.Int32
	s.secretsRunner = func(ctx context.Context) ([]byte, error) {
		secCalls.Add(1)
		return []byte("G Site\nK CF_API_TOKEN set\n"), nil
	}
	for i := 0; i < 3; i++ {
		req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/secrets", nil)
		req.AddCookie(c)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("secrets #%d got %d", i, resp.StatusCode)
		}
	}
	if got := secCalls.Load(); got != 1 {
		t.Fatalf("secretsRunner called %d times within TTL, want 1", got)
	}
	now = now.Add(secretsCacheTTL + time.Second)
	reqSec, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/secrets", nil)
	reqSec.AddCookie(c)
	respSec, _ := http.DefaultClient.Do(reqSec)
	respSec.Body.Close()
	if got := secCalls.Load(); got != 2 {
		t.Fatalf("secretsRunner called %d times after TTL, want 2", got)
	}

	// POST /api/containers/check single-flight
	chkEntered := make(chan struct{}, 1)
	chkRelease := make(chan struct{})
	s.pendingRunner = func(ctx context.Context, dir string) (map[string]string, error) {
		chkEntered <- struct{}{}
		<-chkRelease
		return map[string]string{}, nil
	}
	wg.Go(func() {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/containers/check", strings.NewReader("{}"))
		req.Header.Set("X-Citrine", "1")
		req.AddCookie(c)
		resp, _ := http.DefaultClient.Do(req)
		resp.Body.Close()
	})
	<-chkEntered
	reqChk2, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/containers/check", strings.NewReader("{}"))
	reqChk2.Header.Set("X-Citrine", "1")
	reqChk2.AddCookie(c)
	respChk2, _ := http.DefaultClient.Do(reqChk2)
	respChk2.Body.Close()
	close(chkRelease)
	wg.Wait()
	if respChk2.StatusCode != http.StatusConflict {
		t.Fatalf("concurrent containers/check got %d, want 409", respChk2.StatusCode)
	}

	// Caps on /api/events and /api/logs/stream
	for i := 0; i < maxEventSubs; i++ {
		s.eventsSem <- struct{}{}
	}
	reqEvCap, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/events", nil)
	reqEvCap.AddCookie(c)
	respEvCap, _ := http.DefaultClient.Do(reqEvCap)
	respEvCap.Body.Close()
	for i := 0; i < maxEventSubs; i++ {
		<-s.eventsSem
	}
	if respEvCap.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("events cap overflow got %d, want 429", respEvCap.StatusCode)
	}

	for i := 0; i < maxLogStreams; i++ {
		s.logStreamSem <- struct{}{}
	}
	reqLogCap, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/logs/stream", nil)
	reqLogCap.AddCookie(c)
	respLogCap, _ := http.DefaultClient.Do(reqLogCap)
	respLogCap.Body.Close()
	for i := 0; i < maxLogStreams; i++ {
		<-s.logStreamSem
	}
	if respLogCap.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("logs cap overflow got %d, want 429", respLogCap.StatusCode)
	}
}

func TestSSEDeliversInitialState(t *testing.T) {
	_, ts := newTestServer(t)
	c := unlockTestSession(t, ts)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events?tab=overview", nil)
	req.AddCookie(c)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		t.Fatalf("Content-Type = %q", ct)
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "no-cache, no-store" {
		t.Fatalf("SSE Cache-Control = %q, want no-cache, no-store", cc)
	}
	sc := bufio.NewScanner(resp.Body)
	gotEvent, gotData := false, false
	for sc.Scan() {
		line := sc.Text()
		if line == "event: state" {
			gotEvent = true
		}
		if strings.HasPrefix(line, "data: ") && strings.Contains(line, `"overview"`) {
			gotData = true
			break
		}
	}
	if !gotEvent || !gotData {
		t.Fatalf("SSE initial state missing: event=%v data=%v", gotEvent, gotData)
	}
}

func TestTerminalWebSocketHostPTYOriginAgyGateAndLifecycle(t *testing.T) {
	s, ts := newTestServer(t)
	c := unlockTestSession(t, ts)
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/terminal/ws?kind=host&cols=80&rows=24"

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()

	// Cross-origin WS rejected
	_, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"https://evil.example"}, "Cookie": {c.String()}},
	})
	if err == nil {
		t.Fatal("cross-origin websocket unexpectedly succeeded")
	}
	if resp != nil && resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin ws got %d, want 403", resp.StatusCode)
	}

	// Unknown container rejected
	reqBad, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/terminal/ws?kind=container&name=nope", nil)
	reqBad.AddCookie(c)
	respBad, _ := http.DefaultClient.Do(reqBad)
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("unknown container ws got %d, want 400", respBad.StatusCode)
	}

	// Agy not installed -> meta.agyInstalled=false and WS rejected with 409 agy_install_required without install=1
	home := t.TempDir()
	t.Setenv("HOME", home)
	reqSt, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/state", nil)
	reqSt.AddCookie(c)
	respSt, _ := http.DefaultClient.Do(reqSt)
	var st struct {
		Meta metaDTO `json:"meta"`
	}
	_ = json.NewDecoder(respSt.Body).Decode(&st)
	respSt.Body.Close()
	if st.Meta.AgyInstalled {
		t.Fatal("meta.agyInstalled = true with empty HOME")
	}

	reqAgy, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/terminal/ws?kind=agy", nil)
	reqAgy.AddCookie(c)
	respAgy, _ := http.DefaultClient.Do(reqAgy)
	var agyErr map[string]string
	_ = json.NewDecoder(respAgy.Body).Decode(&agyErr)
	respAgy.Body.Close()
	if respAgy.StatusCode != http.StatusConflict || agyErr["code"] != "agy_install_required" {
		t.Fatalf("unconfirmed agy ws got %d %v, want 409 agy_install_required", respAgy.StatusCode, agyErr)
	}

	// PTY concurrency cap -> 429
	for i := 0; i < maxPTYSessions; i++ {
		s.ptySem <- struct{}{}
	}
	reqCap, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/terminal/ws?kind=host", nil)
	reqCap.AddCookie(c)
	respCap, _ := http.DefaultClient.Do(reqCap)
	respCap.Body.Close()
	for i := 0; i < maxPTYSessions; i++ {
		<-s.ptySem
	}
	if respCap.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("PTY cap overflow got %d, want 429", respCap.StatusCode)
	}

	// Valid host PTY session + background child holding slave fd does NOT deadlock
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {ts.URL}, "Cookie": {c.String()}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()

	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":100,"rows":30}`)); err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageBinary, []byte("echo citrine-pty-ok && (sleep 30 &) && exit\n")); err != nil {
		t.Fatal(err)
	}

	var out strings.Builder
	gotExit := false
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if typ == websocket.MessageBinary {
			out.Write(data)
		} else if typ == websocket.MessageText {
			var msg struct {
				Type string `json:"type"`
				Code int    `json:"code"`
			}
			if json.Unmarshal(data, &msg) == nil && msg.Type == "exit" {
				if msg.Code != 0 {
					t.Fatalf("pty exit code = %d, want 0", msg.Code)
				}
				gotExit = true
				break
			}
		}
	}
	if !strings.Contains(out.String(), "citrine-pty-ok") {
		t.Fatalf("pty output missing marker: %q", out.String())
	}
	if !gotExit {
		t.Fatal("did not receive exit message from PTY websocket (possible readDone deadlock)")
	}

	// PTY idle timeout closes idle session promptly
	sIdle, tsIdle := newTestServer(t)
	sIdle.ptyIdleTimeout = 150 * time.Millisecond
	cIdle := unlockTestSession(t, tsIdle)
	idleURL := "ws" + strings.TrimPrefix(tsIdle.URL, "http") + "/api/terminal/ws?kind=host&cols=80&rows=24"

	idleConn, _, err := websocket.Dial(ctx, idleURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {tsIdle.URL}, "Cookie": {cIdle.String()}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer idleConn.CloseNow()
	idleDone := make(chan error, 1)
	go func() {
		for {
			if _, _, err := idleConn.Read(ctx); err != nil {
				idleDone <- err
				return
			}
		}
	}()
	select {
	case <-idleDone:
	case <-time.After(3 * time.Second):
		t.Fatal("idle PTY did not close after ptyIdleTimeout")
	}
}

func TestTaskStdoutStderrSeparationBoundedOutputAndAskpass(t *testing.T) {
	// 1. Child stdout mentioning sudo error must NOT trigger errPassword
	tmpDir := t.TempDir()
	fakeSudo := filepath.Join(tmpDir, "sudo")
	script := "#!/bin/sh\necho 'Sorry, try again.'\nexit 1\n"
	if err := os.WriteFile(fakeSudo, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	oldDirs := sysBinDirs
	sysBinDirs = []string{tmpDir}
	oldEuid := geteuid
	geteuid = func() int { return 1001 }
	t.Cleanup(func() {
		sysBinDirs = oldDirs
		geteuid = oldEuid
	})

	tk := &task{id: 1, spec: spec{argv: []string{"/bin/true"}, root: true}, started: time.Now(), running: true}
	var gotErr error
	executeTask(context.Background(), tk, "", []byte("pw"), false, nil, func(_ int, err error) {
		gotErr = err
	})
	if errors.Is(gotErr, errPassword) {
		t.Fatalf("child stdout falsely triggered errPassword: %v", gotErr)
	}
	if gotErr == nil {
		t.Fatal("expected nonzero exit error from fake sudo")
	}

	// 2. Output buffer cap in executeTask
	sysBinDirs = oldDirs
	geteuid = oldEuid
	tkBig := &task{
		id:      2,
		spec:    spec{argv: []string{"/bin/sh", "-c", "head -c 1500000 /dev/zero | tr '\\0' 'x'"}},
		started: time.Now(),
		running: true,
	}
	executeTask(context.Background(), tkBig, "", nil, true, nil, nil)
	snap := tkBig.snapshot()
	foundTrunc := false
	for _, l := range snap.Lines {
		if strings.Contains(l.Text, "output truncated") {
			foundTrunc = true
		}
		if len(l.Text) > maxTaskOutputBytes+16 {
			t.Fatalf("task line exceeded output cap: len=%d", len(l.Text))
		}
	}
	if !foundTrunc {
		t.Fatal("expected truncation notice for oversized task output")
	}

	// 3. Askpass Unix socket single-use delivery, SO_PEERCRED, and cleanup
	ap, err := startAskpass([]byte("top-secret-pw"))
	if err != nil {
		t.Fatal(err)
	}
	sockPath := filepath.Join(filepath.Dir(ap.path), "sock")
	conn, err := net.DialTimeout("unix", sockPath, 2*time.Second)
	if err != nil {
		ap.Close()
		t.Fatalf("dial askpass socket: %v", err)
	}
	got, err := io.ReadAll(conn)
	conn.Close()
	if err != nil {
		ap.Close()
		t.Fatal(err)
	}
	if string(got) != "top-secret-pw\n" {
		ap.Close()
		t.Fatalf("askpass delivered %q, want %q", string(got), "top-secret-pw\n")
	}
	// Second connection must fail (single-use)
	if conn2, err := net.DialTimeout("unix", sockPath, 200*time.Millisecond); err == nil {
		b2, _ := io.ReadAll(conn2)
		conn2.Close()
		if len(b2) > 0 {
			t.Fatalf("askpass delivered password twice: %q", string(b2))
		}
	}
	dir := ap.dir
	ap.Close()
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("askpass dir %s was not cleaned up", dir)
	}
}

package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	maxPasskeys          = 16
	maxPendingCeremonies = 16
	ceremonyTTL          = 2 * time.Minute
	maxPasskeyNameRunes  = 64
	maxWebAuthnBodyBytes = 64 << 10
)

var (
	errNoPasskeys       = errors.New("no passkeys registered for this host")
	errPasskeyNotFound  = errors.New("passkey not found")
	errPasskeyLimit     = errors.New("maximum number of passkeys reached")
	errPasskeyDuplicate = errors.New("this passkey is already registered")
	errCeremonyExpired  = errors.New("passkey request expired; try again")
	errPasskeyOrigin    = errors.New("passkeys require your Tailscale HTTPS URL or localhost")
	errPasskeyCloned    = errors.New("authenticator signature counter check failed")
)

type passkeyRecord struct {
	ID         string              `json:"id"`
	Name       string              `json:"name"`
	RPID       string              `json:"rpId"`
	CreatedAt  time.Time           `json:"createdAt"`
	LastUsedAt *time.Time          `json:"lastUsedAt,omitempty"`
	Credential webauthn.Credential `json:"credential"`
}

type passkeyFile struct {
	UserID      []byte          `json:"userId"`
	Credentials []passkeyRecord `json:"credentials"`
}

type passkeyDTO struct {
	ID            string     `json:"id"`
	Name          string     `json:"name"`
	RPID          string     `json:"rpId"`
	CreatedAt     time.Time  `json:"createdAt"`
	LastUsedAt    *time.Time `json:"lastUsedAt,omitempty"`
	BackedUp      bool       `json:"backedUp"`
	Transports    []string   `json:"transports,omitempty"`
	CurrentOrigin bool       `json:"currentOrigin"`
}

type pendingCeremony struct {
	kind       string
	rpID       string
	origin     string
	sessionTok string
	data       webauthn.SessionData
	expiresAt  time.Time
}

type passkeyStore struct {
	mu         sync.Mutex
	path       string
	now        func() time.Time
	ceremonies map[string]*pendingCeremony
	loaded     bool
	stamp      string
	file       passkeyFile
}

func defaultPasskeyPath() string {
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "citrine", "passkeys.json")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".config", "citrine", "passkeys.json")
	}
	return ""
}

func newPasskeyStore(path string) *passkeyStore {
	return &passkeyStore{
		path:       path,
		now:        time.Now,
		ceremonies: map[string]*pendingCeremony{},
	}
}

func (p *passkeyStore) loadLocked() error {
	if p.path == "" {
		return errors.New("passkey storage path unavailable")
	}
	st, err := os.Stat(p.path)
	if errors.Is(err, os.ErrNotExist) {
		if !p.loaded || p.stamp != "" {
			p.file = passkeyFile{}
		}
		p.loaded = true
		p.stamp = ""
		return nil
	}
	if err != nil {
		return err
	}
	stamp := fmt.Sprintf("%d:%d", st.ModTime().UnixNano(), st.Size())
	if p.loaded && stamp == p.stamp {
		return nil
	}
	data, err := os.ReadFile(p.path)
	if err != nil {
		return err
	}
	var pf passkeyFile
	if len(bytes.TrimSpace(data)) > 0 {
		if err := json.Unmarshal(data, &pf); err != nil {
			return fmt.Errorf("invalid passkey store: %w", err)
		}
	}
	p.loaded = true
	p.stamp = stamp
	p.file = pf
	return nil
}

func (p *passkeyStore) saveLocked() error {
	if p.path == "" {
		return errors.New("passkey storage path unavailable")
	}
	dir := filepath.Dir(p.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(p.file, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp, err := os.CreateTemp(dir, ".passkeys-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, p.path); err != nil {
		return err
	}
	ok = true
	if st, err := os.Stat(p.path); err == nil {
		p.stamp = fmt.Sprintf("%d:%d", st.ModTime().UnixNano(), st.Size())
	} else {
		p.stamp = ""
	}
	p.loaded = true
	return nil
}

func (p *passkeyStore) sweepCeremoniesLocked(now time.Time) {
	for id, c := range p.ceremonies {
		if now.After(c.expiresAt) {
			delete(p.ceremonies, id)
		}
	}
}

func (p *passkeyStore) putCeremonyLocked(c *pendingCeremony) (string, error) {
	now := p.now()
	p.sweepCeremoniesLocked(now)
	for len(p.ceremonies) >= maxPendingCeremonies {
		var oldestID string
		var oldest *pendingCeremony
		for id, cur := range p.ceremonies {
			if oldest == nil || cur.expiresAt.Before(oldest.expiresAt) {
				oldestID, oldest = id, cur
			}
		}
		if oldest == nil {
			break
		}
		delete(p.ceremonies, oldestID)
	}
	var raw [24]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	id := hex.EncodeToString(raw[:])
	p.ceremonies[id] = c
	return id, nil
}

func (p *passkeyStore) takeCeremonyLocked(id, kind, rpID, origin, sessionTok string) (*pendingCeremony, error) {
	now := p.now()
	p.sweepCeremoniesLocked(now)
	c, ok := p.ceremonies[id]
	if !ok {
		return nil, errCeremonyExpired
	}
	if c.kind != kind || c.rpID != rpID || c.origin != origin || (kind == "register" && c.sessionTok != sessionTok) {
		return nil, errCeremonyExpired
	}
	delete(p.ceremonies, id)
	if now.After(c.expiresAt) {
		return nil, errCeremonyExpired
	}
	return c, nil
}

type passkeyUser struct {
	id          []byte
	name        string
	displayName string
	creds       []webauthn.Credential
}

func (u passkeyUser) WebAuthnID() []byte                         { return u.id }
func (u passkeyUser) WebAuthnName() string                       { return u.name }
func (u passkeyUser) WebAuthnDisplayName() string                { return u.displayName }
func (u passkeyUser) WebAuthnCredentials() []webauthn.Credential { return u.creds }

func (p *passkeyStore) userLocked(rpID, userName, hostname string) (passkeyUser, error) {
	if len(p.file.UserID) == 0 {
		uid := make([]byte, 32)
		if _, err := rand.Read(uid); err != nil {
			return passkeyUser{}, err
		}
		p.file.UserID = uid
	}
	acct := clean(userName)
	host := clean(hostname)
	switch {
	case acct != "" && host != "":
		acct = acct + "@" + host
	case acct == "" && host != "":
		acct = host
	case acct == "":
		acct = "citrine"
	}
	var creds []webauthn.Credential
	for _, r := range p.file.Credentials {
		if strings.EqualFold(r.RPID, rpID) {
			creds = append(creds, r.Credential)
		}
	}
	return passkeyUser{
		id:          bytes.Clone(p.file.UserID),
		name:        acct,
		displayName: acct,
		creds:       creds,
	}, nil
}

func newWebAuthn(rpID, origin string) (*webauthn.WebAuthn, error) {
	return webauthn.New(&webauthn.Config{
		RPID:                              rpID,
		RPDisplayName:                     "Citrine",
		RPOrigins:                         []string{origin},
		AttestationPreference:             protocol.PreferNoAttestation,
		ExtensionsUnsolicitedOutputPolicy: protocol.UnsolicitedOutputPolicyIgnore,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementPreferred,
			UserVerification: protocol.VerificationRequired,
		},
		Timeouts: webauthn.TimeoutsConfig{
			Login:        webauthn.TimeoutConfig{Enforce: false, Timeout: ceremonyTTL},
			Registration: webauthn.TimeoutConfig{Enforce: false, Timeout: ceremonyTTL},
		},
	})
}

func requestWebAuthnOrigin(r *http.Request, tsDNS string, tsKnown bool) (rpID, origin string, ok bool) {
	if !allowedHost(r.Host, tsDNS, tsKnown) {
		return "", "", false
	}
	host, valid := parseHostHeader(r.Host)
	if !valid || host == "" {
		return "", "", false
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return "", "", false
	}
	scheme := "http"
	if isSecureRequest(r) {
		scheme = "https"
	}
	if host != "localhost" && scheme != "https" {
		return "", "", false
	}
	hostPort := strings.ToLower(strings.TrimSpace(r.Host))
	switch scheme {
	case "https":
		hostPort = strings.TrimSuffix(hostPort, ":443")
	case "http":
		hostPort = strings.TrimSuffix(hostPort, ":80")
	}
	return host, scheme + "://" + hostPort, true
}

func sanitizePasskeyName(raw string) string {
	s := strings.TrimSpace(clean(raw))
	if s == "" {
		return "Passkey"
	}
	if utf8.RuneCountInString(s) > maxPasskeyNameRunes {
		r := []rune(s)
		s = strings.TrimSpace(string(r[:maxPasskeyNameRunes]))
	}
	if s == "" {
		return "Passkey"
	}
	return s
}

func recordToDTO(r passkeyRecord, currentRPID string) passkeyDTO {
	var transports []string
	for _, tr := range r.Credential.Transport {
		if s := string(tr); s != "" {
			transports = append(transports, s)
		}
	}
	return passkeyDTO{
		ID:            r.ID,
		Name:          r.Name,
		RPID:          r.RPID,
		CreatedAt:     r.CreatedAt,
		LastUsedAt:    r.LastUsedAt,
		BackedUp:      r.Credential.Flags.BackupState,
		Transports:    transports,
		CurrentOrigin: currentRPID != "" && strings.EqualFold(r.RPID, currentRPID),
	}
}

func (p *passkeyStore) hasForRPID(rpID string) bool {
	if rpID == "" {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return false
	}
	for _, r := range p.file.Credentials {
		if strings.EqualFold(r.RPID, rpID) {
			return true
		}
	}
	return false
}

func (p *passkeyStore) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return 0
	}
	return len(p.file.Credentials)
}

func (p *passkeyStore) list(currentRPID string) ([]passkeyDTO, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return nil, err
	}
	out := make([]passkeyDTO, 0, len(p.file.Credentials))
	for _, r := range p.file.Credentials {
		out = append(out, recordToDTO(r, currentRPID))
	}
	return out, nil
}

func (p *passkeyStore) beginRegistration(rpID, origin, sessionTok, userName, hostname string) (string, *protocol.CredentialCreation, error) {
	wa, err := newWebAuthn(rpID, origin)
	if err != nil {
		return "", nil, err
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return "", nil, err
	}
	if len(p.file.Credentials) >= maxPasskeys {
		return "", nil, errPasskeyLimit
	}
	user, err := p.userLocked(rpID, userName, hostname)
	if err != nil {
		return "", nil, err
	}
	exclusions := make([]protocol.CredentialDescriptor, 0, len(user.creds))
	for _, c := range user.creds {
		exclusions = append(exclusions, c.Descriptor())
	}
	opts := []webauthn.RegistrationOption{
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementPreferred,
			UserVerification: protocol.VerificationRequired,
		}),
	}
	if len(exclusions) > 0 {
		opts = append(opts, webauthn.WithExclusions(exclusions))
	}
	creation, sd, err := wa.BeginRegistration(user, opts...)
	if err != nil {
		return "", nil, err
	}
	id, err := p.putCeremonyLocked(&pendingCeremony{
		kind:       "register",
		rpID:       rpID,
		origin:     origin,
		sessionTok: sessionTok,
		data:       *sd,
		expiresAt:  p.now().Add(ceremonyTTL),
	})
	if err != nil {
		return "", nil, err
	}
	return id, creation, nil
}

func (p *passkeyStore) finishRegistration(rpID, origin, sessionTok, challengeID, name, userName, hostname string, rawCred json.RawMessage) (passkeyDTO, error) {
	wa, err := newWebAuthn(rpID, origin)
	if err != nil {
		return passkeyDTO{}, err
	}
	pcc, err := protocol.ParseCredentialCreationResponseBytes(rawCred)
	if err != nil {
		return passkeyDTO{}, fmt.Errorf("invalid passkey response: %w", err)
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	ceremony, err := p.takeCeremonyLocked(challengeID, "register", rpID, origin, sessionTok)
	if err != nil {
		return passkeyDTO{}, err
	}
	if err := p.loadLocked(); err != nil {
		return passkeyDTO{}, err
	}
	if len(p.file.UserID) == 0 && len(ceremony.data.UserID) > 0 {
		p.file.UserID = bytes.Clone(ceremony.data.UserID)
	}
	if len(p.file.Credentials) >= maxPasskeys {
		return passkeyDTO{}, errPasskeyLimit
	}
	user, err := p.userLocked(rpID, userName, hostname)
	if err != nil {
		return passkeyDTO{}, err
	}
	cred, err := wa.CreateCredential(user, ceremony.data, pcc)
	if err != nil {
		return passkeyDTO{}, err
	}
	credID := base64.RawURLEncoding.EncodeToString(cred.ID)
	for _, existing := range p.file.Credentials {
		if existing.ID == credID || bytes.Equal(existing.Credential.ID, cred.ID) {
			return passkeyDTO{}, errPasskeyDuplicate
		}
	}
	rec := passkeyRecord{
		ID:         credID,
		Name:       sanitizePasskeyName(name),
		RPID:       rpID,
		CreatedAt:  p.now().UTC(),
		Credential: *cred,
	}
	p.file.Credentials = append(p.file.Credentials, rec)
	if err := p.saveLocked(); err != nil {
		p.file.Credentials = p.file.Credentials[:len(p.file.Credentials)-1]
		return passkeyDTO{}, err
	}
	return recordToDTO(rec, rpID), nil
}

func (p *passkeyStore) beginLogin(rpID, origin, userName, hostname string) (string, *protocol.CredentialAssertion, error) {
	wa, err := newWebAuthn(rpID, origin)
	if err != nil {
		return "", nil, err
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return "", nil, err
	}
	user, err := p.userLocked(rpID, userName, hostname)
	if err != nil {
		return "", nil, err
	}
	if len(user.creds) == 0 {
		return "", nil, errNoPasskeys
	}
	assertion, sd, err := wa.BeginLogin(user, webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		return "", nil, err
	}
	id, err := p.putCeremonyLocked(&pendingCeremony{
		kind:      "login",
		rpID:      rpID,
		origin:    origin,
		data:      *sd,
		expiresAt: p.now().Add(ceremonyTTL),
	})
	if err != nil {
		return "", nil, err
	}
	return id, assertion, nil
}

func (p *passkeyStore) finishLogin(rpID, origin, challengeID, userName, hostname string, rawCred json.RawMessage) error {
	wa, err := newWebAuthn(rpID, origin)
	if err != nil {
		return err
	}
	par, err := protocol.ParseCredentialRequestResponseBytes(rawCred)
	if err != nil {
		return fmt.Errorf("invalid passkey assertion: %w", err)
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	ceremony, err := p.takeCeremonyLocked(challengeID, "login", rpID, origin, "")
	if err != nil {
		return err
	}
	if err := p.loadLocked(); err != nil {
		return err
	}
	user, err := p.userLocked(rpID, userName, hostname)
	if err != nil {
		return err
	}
	if len(user.creds) == 0 {
		return errNoPasskeys
	}
	cred, err := wa.ValidateLogin(user, ceremony.data, par)
	if err != nil {
		return err
	}
	if cred.Authenticator.CloneWarning {
		return errPasskeyCloned
	}
	now := p.now().UTC()
	for i := range p.file.Credentials {
		if bytes.Equal(p.file.Credentials[i].Credential.ID, cred.ID) && strings.EqualFold(p.file.Credentials[i].RPID, rpID) {
			p.file.Credentials[i].Credential.Authenticator = cred.Authenticator
			p.file.Credentials[i].Credential.Flags = cred.Flags
			p.file.Credentials[i].LastUsedAt = &now
			_ = p.saveLocked()
			break
		}
	}
	return nil
}

func (p *passkeyStore) delete(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return errPasskeyNotFound
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err := p.loadLocked(); err != nil {
		return err
	}
	idx := slices.IndexFunc(p.file.Credentials, func(r passkeyRecord) bool { return r.ID == id })
	if idx < 0 {
		return errPasskeyNotFound
	}
	backup := slices.Clone(p.file.Credentials)
	p.file.Credentials = slices.Delete(p.file.Credentials, idx, idx+1)
	if err := p.saveLocked(); err != nil {
		p.file.Credentials = backup
		return err
	}
	return nil
}

func (s *server) webAuthnContext(r *http.Request) (rpID, origin string, ok bool) {
	s.hub.mu.RLock()
	tsDNS := s.hub.s.tailnet.val.self.dns
	tsOK := s.hub.s.tailnet.ok
	s.hub.mu.RUnlock()
	return requestWebAuthnOrigin(r, tsDNS, tsOK)
}

func (s *server) passkeyIdentity() (userName, hostname string) {
	s.hub.mu.RLock()
	userName = s.hub.cfg["USER_NAME"]
	hostname = s.hub.host
	s.hub.mu.RUnlock()
	if userName == "" {
		userName = currentUser()
	}
	return userName, hostname
}

func (s *server) requireSudoUnlocked(w http.ResponseWriter, r *http.Request) bool {
	if s.hub.sudoState() == sudoFree {
		return true
	}
	if !s.auth.hasSudo(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{
			"error": "sudo password required",
			"code":  "sudo_required",
		})
		return false
	}
	return true
}

func (s *server) handlePasskeysList(w http.ResponseWriter, r *http.Request) {
	rpID, _, supported := s.webAuthnContext(r)
	items, err := s.passkeys.list(rpID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"supported": supported,
		"rpId":      rpID,
		"passkeys":  items,
	})
}

func (s *server) handlePasskeysRegisterBegin(w http.ResponseWriter, r *http.Request) {
	if s.hub.sudoState() != sudoAsks {
		writeError(w, http.StatusForbidden, "passkey enrollment requires password-protected sudo")
		return
	}
	if !s.requireSudoUnlocked(w, r) {
		return
	}
	rpID, origin, ok := s.webAuthnContext(r)
	if !ok {
		writeError(w, http.StatusBadRequest, errPasskeyOrigin.Error())
		return
	}
	userName, hostname := s.passkeyIdentity()
	challengeID, creation, err := s.passkeys.beginRegistration(rpID, origin, s.auth.token(r), userName, hostname)
	if err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, errPasskeyLimit) {
			code = http.StatusConflict
		}
		writeError(w, code, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challengeId": challengeID,
		"options":     creation,
	})
}

func (s *server) handlePasskeysRegisterFinish(w http.ResponseWriter, r *http.Request) {
	if s.hub.sudoState() != sudoAsks {
		writeError(w, http.StatusForbidden, "passkey enrollment requires password-protected sudo")
		return
	}
	if !s.requireSudoUnlocked(w, r) {
		return
	}
	rpID, origin, ok := s.webAuthnContext(r)
	if !ok {
		writeError(w, http.StatusBadRequest, errPasskeyOrigin.Error())
		return
	}
	var req struct {
		ChallengeID string          `json:"challengeId"`
		Name        string          `json:"name"`
		Credential  json.RawMessage `json:"credential"`
	}
	if !decodeJSONLimit(w, r, &req, maxWebAuthnBodyBytes) {
		return
	}
	if req.ChallengeID == "" || len(req.Credential) == 0 {
		writeError(w, http.StatusBadRequest, "missing passkey registration data")
		return
	}
	userName, hostname := s.passkeyIdentity()
	dto, err := s.passkeys.finishRegistration(rpID, origin, s.auth.token(r), req.ChallengeID, req.Name, userName, hostname, req.Credential)
	if err != nil {
		code := http.StatusBadRequest
		if errors.Is(err, errPasskeyDuplicate) || errors.Is(err, errPasskeyLimit) {
			code = http.StatusConflict
		}
		writeError(w, code, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"passkey": dto})
}

func (s *server) handlePasskeysDelete(w http.ResponseWriter, r *http.Request) {
	if s.hub.sudoState() != sudoAsks {
		writeError(w, http.StatusForbidden, "passkey management requires password-protected sudo")
		return
	}
	if !s.requireSudoUnlocked(w, r) {
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if !decodeJSONLimit(w, r, &req, 4096) {
		return
	}
	if err := s.passkeys.delete(req.ID); err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, errPasskeyNotFound) {
			code = http.StatusNotFound
		}
		writeError(w, code, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *server) handlePasskeysLoginBegin(w http.ResponseWriter, r *http.Request) {
	switch s.hub.sudoState() {
	case sudoFree:
		writeJSON(w, http.StatusOK, map[string]any{"unlocked": true, "authenticated": true})
		return
	case sudoAbsent:
		writeError(w, http.StatusForbidden, "sudo is unavailable on this host")
		return
	case sudoUnknown:
		writeError(w, http.StatusServiceUnavailable, "sudo status unavailable")
		return
	}
	if err := s.auth.checkBackoff(); err != nil {
		var rle rateLimitError
		if errors.As(err, &rle) {
			w.Header().Set("Retry-After", strconv.Itoa(rle.retryAfterSeconds()))
			writeError(w, http.StatusTooManyRequests, rle.Error())
			return
		}
	}
	rpID, origin, ok := s.webAuthnContext(r)
	if !ok {
		writeError(w, http.StatusBadRequest, errPasskeyOrigin.Error())
		return
	}
	userName, hostname := s.passkeyIdentity()
	challengeID, assertion, err := s.passkeys.beginLogin(rpID, origin, userName, hostname)
	if err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, errNoPasskeys) {
			code = http.StatusNotFound
		}
		writeError(w, code, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challengeId": challengeID,
		"options":     assertion,
	})
}

func (s *server) handlePasskeysLoginFinish(w http.ResponseWriter, r *http.Request) {
	switch s.hub.sudoState() {
	case sudoFree:
		writeJSON(w, http.StatusOK, map[string]any{"unlocked": true, "authenticated": true})
		return
	case sudoAbsent:
		writeError(w, http.StatusForbidden, "sudo is unavailable on this host")
		return
	case sudoUnknown:
		writeError(w, http.StatusServiceUnavailable, "sudo status unavailable")
		return
	}
	if err := s.auth.checkBackoff(); err != nil {
		var rle rateLimitError
		if errors.As(err, &rle) {
			w.Header().Set("Retry-After", strconv.Itoa(rle.retryAfterSeconds()))
			writeError(w, http.StatusTooManyRequests, rle.Error())
			return
		}
	}
	rpID, origin, ok := s.webAuthnContext(r)
	if !ok {
		writeError(w, http.StatusBadRequest, errPasskeyOrigin.Error())
		return
	}
	var req struct {
		ChallengeID string          `json:"challengeId"`
		Credential  json.RawMessage `json:"credential"`
	}
	if !decodeJSONLimit(w, r, &req, maxWebAuthnBodyBytes) {
		return
	}
	if req.ChallengeID == "" || len(req.Credential) == 0 {
		writeError(w, http.StatusBadRequest, "missing passkey assertion")
		return
	}
	userName, hostname := s.passkeyIdentity()
	if err := s.passkeys.finishLogin(rpID, origin, req.ChallengeID, userName, hostname, req.Credential); err != nil {
		s.auth.recordFailure()
		writeError(w, http.StatusUnauthorized, errText(err))
		return
	}
	exp, err := s.auth.unlockPasskey(w, r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, errText(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated":    true,
		"unlocked":         false,
		"sessionExpiresAt": exp,
	})
}

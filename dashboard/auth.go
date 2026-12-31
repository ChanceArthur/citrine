package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookie     = "citrine_session"
	sudoIdleTTL       = 15 * time.Minute
	sudoMaxTTL        = 60 * time.Minute
	maxAuthEntries    = 16
	verifyConcurrency = 2
	authFailWindow    = 15 * time.Minute
	maxAuthBackoff    = 5 * time.Minute
)

type rateLimitError struct {
	retryAfter time.Duration
}

func (e rateLimitError) Error() string {
	secs := max(1, int(math.Ceil(e.retryAfter.Seconds())))
	return fmt.Sprintf("too many failed attempts; try again in %ds", secs)
}

func (e rateLimitError) retryAfterSeconds() int {
	return max(1, int(math.Ceil(e.retryAfter.Seconds())))
}

type sudoEntry struct {
	password      []byte
	viaPasskey    bool
	createdAt     time.Time
	expiresAt     time.Time
	sudoCreatedAt time.Time
	sudoExpiresAt time.Time
	ctx           context.Context
	cancel        context.CancelFunc
}

type authStore struct {
	mu           sync.Mutex
	entries      map[string]*sudoEntry
	verify       func([]byte) error
	verifySem    chan struct{}
	now          func() time.Time
	fails        int
	lastFail     time.Time
	blockedUntil time.Time
}

func newAuthStore() *authStore {
	return &authStore{
		entries:   map[string]*sudoEntry{},
		verify:    verifySudoPassword,
		verifySem: make(chan struct{}, verifyConcurrency),
		now:       time.Now,
	}
}

func (a *authStore) clearSudoLocked(e *sudoEntry) {
	clear(e.password)
	e.password = nil
	e.sudoCreatedAt = time.Time{}
	e.sudoExpiresAt = time.Time{}
}

func (a *authStore) evictLocked(tok string, e *sudoEntry) {
	a.clearSudoLocked(e)
	if e.cancel != nil {
		e.cancel()
	}
	delete(a.entries, tok)
}

func (a *authStore) sweepLocked(now time.Time) {
	for tok, e := range a.entries {
		if len(e.password) > 0 && (now.After(e.sudoExpiresAt) || now.Sub(e.sudoCreatedAt) > sudoMaxTTL) {
			a.clearSudoLocked(e)
		}
		if now.After(e.expiresAt) || now.Sub(e.createdAt) > sudoMaxTTL {
			a.evictLocked(tok, e)
		}
	}
}

func (a *authStore) sweep() {
	a.mu.Lock()
	a.sweepLocked(a.now())
	a.mu.Unlock()
}

func (a *authStore) closeAll() {
	a.mu.Lock()
	for tok, e := range a.entries {
		a.evictLocked(tok, e)
	}
	a.mu.Unlock()
}

func (a *authStore) runReaper(ctx context.Context, interval time.Duration) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			a.closeAll()
			return
		case <-tick.C:
			a.sweep()
		}
	}
}

func (a *authStore) token(r *http.Request) string {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return ""
	}
	return c.Value
}

func slideTTL(now, created time.Time) time.Time {
	exp := now.Add(sudoIdleTTL)
	if hard := created.Add(sudoMaxTTL); exp.After(hard) {
		exp = hard
	}
	return exp
}

func (a *authStore) session(r *http.Request, slide bool) (context.Context, bool, time.Time) {
	tok := a.token(r)
	if tok == "" {
		return nil, false, time.Time{}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	a.sweepLocked(now)
	e, ok := a.entries[tok]
	if !ok {
		return nil, false, time.Time{}
	}
	if slide {
		e.expiresAt = slideTTL(now, e.createdAt)
		if len(e.password) > 0 {
			e.sudoExpiresAt = slideTTL(now, e.sudoCreatedAt)
		}
	}
	return e.ctx, true, e.expiresAt
}

func (a *authStore) getPassword(r *http.Request) ([]byte, bool, time.Time) {
	tok := a.token(r)
	if tok == "" {
		return nil, false, time.Time{}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	a.sweepLocked(now)
	e, ok := a.entries[tok]
	if !ok || len(e.password) == 0 {
		return nil, false, time.Time{}
	}
	e.expiresAt = slideTTL(now, e.createdAt)
	e.sudoExpiresAt = slideTTL(now, e.sudoCreatedAt)
	return bytes.Clone(e.password), true, e.sudoExpiresAt
}

func (a *authStore) hasSudo(r *http.Request) bool {
	tok := a.token(r)
	if tok == "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	a.sweepLocked(now)
	e, ok := a.entries[tok]
	if !ok || len(e.password) == 0 {
		return false
	}
	e.expiresAt = slideTTL(now, e.createdAt)
	e.sudoExpiresAt = slideTTL(now, e.sudoCreatedAt)
	return true
}

func (a *authStore) peekFull(r *http.Request) (authed bool, sessExp time.Time, sudoOK bool, sudoExp time.Time) {
	tok := a.token(r)
	if tok == "" {
		return false, time.Time{}, false, time.Time{}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	a.sweepLocked(now)
	e, ok := a.entries[tok]
	if !ok {
		return false, time.Time{}, false, time.Time{}
	}
	if len(e.password) > 0 {
		return true, e.expiresAt, true, e.sudoExpiresAt
	}
	return true, e.expiresAt, false, time.Time{}
}

func (a *authStore) checkBackoff() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if !a.lastFail.IsZero() && now.Sub(a.lastFail) > authFailWindow {
		a.fails = 0
		a.blockedUntil = time.Time{}
		a.lastFail = time.Time{}
	}
	if now.Before(a.blockedUntil) {
		return rateLimitError{retryAfter: a.blockedUntil.Sub(now)}
	}
	return nil
}

func (a *authStore) recordFailure() {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if !a.lastFail.IsZero() && now.Sub(a.lastFail) > authFailWindow {
		a.fails = 0
	}
	a.fails++
	a.lastFail = now
	if a.fails >= 3 {
		shift := min(a.fails-2, 10)
		delay := min(time.Second<<shift, maxAuthBackoff)
		a.blockedUntil = now.Add(delay)
	}
}

func (a *authStore) evictOverflowLocked() {
	for len(a.entries) >= maxAuthEntries {
		var oldestTok string
		var oldest *sudoEntry
		for k, e := range a.entries {
			if oldest == nil || e.expiresAt.Before(oldest.expiresAt) || (e.expiresAt.Equal(oldest.expiresAt) && e.createdAt.Before(oldest.createdAt)) {
				oldestTok, oldest = k, e
			}
		}
		if oldest == nil {
			break
		}
		a.evictLocked(oldestTok, oldest)
	}
}

func (a *authStore) setSessionCookie(w http.ResponseWriter, r *http.Request, tok string) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    tok,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   isSecureRequest(r),
		MaxAge:   int(sudoMaxTTL.Seconds()),
	})
}

func (a *authStore) unlock(w http.ResponseWriter, r *http.Request, password []byte) (time.Time, time.Time, error) {
	if len(password) == 0 || len(password) > maxPasswordBytes || bytes.IndexAny(password, "\r\n\x00") >= 0 {
		return time.Time{}, time.Time{}, errors.New("enter a valid password")
	}
	if err := a.checkBackoff(); err != nil {
		return time.Time{}, time.Time{}, err
	}

	select {
	case a.verifySem <- struct{}{}:
		defer func() { <-a.verifySem }()
	default:
		return time.Time{}, time.Time{}, rateLimitError{retryAfter: time.Second}
	}

	if err := a.verify(password); err != nil {
		a.recordFailure()
		return time.Time{}, time.Time{}, err
	}

	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return time.Time{}, time.Time{}, err
	}
	tok := hex.EncodeToString(raw[:])
	now := a.now()
	exp := now.Add(sudoIdleTTL)

	a.mu.Lock()
	a.fails = 0
	a.blockedUntil = time.Time{}
	a.lastFail = time.Time{}
	a.sweepLocked(now)

	old := a.token(r)
	if old != "" {
		if existing, ok := a.entries[old]; ok {
			// Preserve active streams across step-up elevation while rotating the cookie token.
			delete(a.entries, old)
			a.clearSudoLocked(existing)
			existing.password = bytes.Clone(password)
			existing.createdAt = now
			existing.expiresAt = exp
			existing.sudoCreatedAt = now
			existing.sudoExpiresAt = exp
			a.entries[tok] = existing
			a.mu.Unlock()
			a.setSessionCookie(w, r, tok)
			return exp, exp, nil
		}
	}

	a.evictOverflowLocked()
	sctx, scancel := context.WithCancel(context.Background())
	a.entries[tok] = &sudoEntry{
		password:      bytes.Clone(password),
		createdAt:     now,
		expiresAt:     exp,
		sudoCreatedAt: now,
		sudoExpiresAt: exp,
		ctx:           sctx,
		cancel:        scancel,
	}
	a.mu.Unlock()

	a.setSessionCookie(w, r, tok)
	return exp, exp, nil
}

func (a *authStore) unlockPasskey(w http.ResponseWriter, r *http.Request) (time.Time, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return time.Time{}, err
	}
	tok := hex.EncodeToString(raw[:])
	now := a.now()
	exp := now.Add(sudoIdleTTL)
	sctx, scancel := context.WithCancel(context.Background())

	a.mu.Lock()
	a.fails = 0
	a.blockedUntil = time.Time{}
	a.lastFail = time.Time{}
	if old := a.token(r); old != "" {
		if e, ok := a.entries[old]; ok {
			a.evictLocked(old, e)
		}
	}
	a.sweepLocked(now)
	a.evictOverflowLocked()
	a.entries[tok] = &sudoEntry{
		viaPasskey: true,
		createdAt:  now,
		expiresAt:  exp,
		ctx:        sctx,
		cancel:     scancel,
	}
	a.mu.Unlock()

	a.setSessionCookie(w, r, tok)
	return exp, nil
}

func (a *authStore) clearSudoOrInvalidate(tok string) {
	if tok == "" {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	e, ok := a.entries[tok]
	if !ok {
		return
	}
	if e.viaPasskey {
		a.clearSudoLocked(e)
		return
	}
	a.evictLocked(tok, e)
}

func (a *authStore) lock(w http.ResponseWriter, r *http.Request) {
	a.invalidate(r)
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   isSecureRequest(r),
		MaxAge:   -1,
	})
}

func (a *authStore) invalidate(r *http.Request) {
	a.invalidateToken(a.token(r))
}

func (a *authStore) invalidateToken(tok string) {
	if tok == "" {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if e, ok := a.entries[tok]; ok {
		a.evictLocked(tok, e)
	}
}

func isLoopbackAddr(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(strings.Trim(host, "[]"))
	return err == nil && ip.Unmap().IsLoopback()
}

func isLoopbackRemote(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, err := netip.ParseAddr(strings.Trim(host, "[]"))
	return err == nil && ip.Unmap().IsLoopback()
}

func isSecureRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	if !isLoopbackRemote(r) {
		return false
	}
	if strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		return true
	}
	return r.Header.Get("Tailscale-User-Login") != ""
}

var tsNetHostRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+\.ts\.net$`)

func parseHostHeader(raw string) (string, bool) {
	if raw == "" || strings.ContainsAny(raw, " \t\r\n/@\\") {
		return "", false
	}
	var host string
	if strings.HasPrefix(raw, "[") {
		if strings.HasSuffix(raw, "]") {
			host = raw[1 : len(raw)-1]
		} else {
			h, p, err := net.SplitHostPort(raw)
			if err != nil || !validPort(p) {
				return "", false
			}
			host = h
		}
	} else if strings.Contains(raw, ":") {
		h, p, err := net.SplitHostPort(raw)
		if err != nil || !validPort(p) {
			return "", false
		}
		host = h
	} else {
		host = raw
	}
	if host == "" {
		return "", false
	}
	return strings.ToLower(host), true
}

func validPort(p string) bool {
	n, err := strconv.Atoi(p)
	return err == nil && n >= 1 && n <= 65535
}

func allowedHost(rawHost, tsDNS string, tsKnown bool) bool {
	host, ok := parseHostHeader(rawHost)
	if !ok {
		return false
	}
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		return true
	}
	if tsKnown && tsDNS != "" {
		return strings.EqualFold(host, strings.TrimSuffix(tsDNS, "."))
	}
	return len(host) <= 253 && tsNetHostRe.MatchString(host)
}

func sameHostPort(a, b, scheme string) bool {
	norm := func(h string) string {
		h = strings.ToLower(h)
		switch scheme {
		case "https":
			return strings.TrimSuffix(h, ":443")
		case "http":
			return strings.TrimSuffix(h, ":80")
		}
		return h
	}
	return norm(a) == norm(b)
}

func checkSameOrigin(r *http.Request, requireHeader bool) bool {
	if sfs := r.Header.Get("Sec-Fetch-Site"); sfs != "" && sfs != "same-origin" && sfs != "none" {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
			return false
		}
		wantScheme := "http"
		if isSecureRequest(r) {
			wantScheme = "https"
		}
		if !strings.EqualFold(u.Scheme, wantScheme) || !sameHostPort(u.Host, r.Host, wantScheme) {
			return false
		}
	}
	if requireHeader && r.Header.Get("X-Citrine") != "1" {
		return false
	}
	return true
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		if isSecureRequest(r) {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

func csrfProtect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			if strings.HasPrefix(r.URL.Path, "/api/") {
				if sfs := r.Header.Get("Sec-Fetch-Site"); sfs != "" && sfs != "same-origin" && sfs != "none" {
					writeError(w, http.StatusForbidden, "cross-site request blocked")
					return
				}
			}
			next.ServeHTTP(w, r)
			return
		}
		if !checkSameOrigin(r, true) {
			writeError(w, http.StatusForbidden, "cross-origin request blocked")
			return
		}
		next.ServeHTTP(w, r)
	})
}

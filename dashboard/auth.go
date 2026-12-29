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
	password  []byte
	createdAt time.Time
	expiresAt time.Time
	ctx       context.Context
	cancel    context.CancelFunc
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

func (a *authStore) evictLocked(tok string, e *sudoEntry) {
	clear(e.password)
	e.password = nil
	if e.cancel != nil {
		e.cancel()
	}
	delete(a.entries, tok)
}

func (a *authStore) sweepLocked(now time.Time) {
	for tok, e := range a.entries {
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
		exp := now.Add(sudoIdleTTL)
		if hard := e.createdAt.Add(sudoMaxTTL); exp.After(hard) {
			exp = hard
		}
		e.expiresAt = exp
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
	if !ok {
		return nil, false, time.Time{}
	}
	exp := now.Add(sudoIdleTTL)
	if hard := e.createdAt.Add(sudoMaxTTL); exp.After(hard) {
		exp = hard
	}
	e.expiresAt = exp
	return bytes.Clone(e.password), true, e.expiresAt
}

func (a *authStore) peek(r *http.Request) (bool, time.Time) {
	_, ok, exp := a.session(r, false)
	return ok, exp
}

func (a *authStore) unlock(w http.ResponseWriter, r *http.Request, password []byte) (time.Time, error) {
	if len(password) == 0 || len(password) > maxPasswordBytes || bytes.IndexAny(password, "\r\n\x00") >= 0 {
		return time.Time{}, errors.New("enter a valid password")
	}

	a.mu.Lock()
	now := a.now()
	if !a.lastFail.IsZero() && now.Sub(a.lastFail) > authFailWindow {
		a.fails = 0
		a.blockedUntil = time.Time{}
		a.lastFail = time.Time{}
	}
	if now.Before(a.blockedUntil) {
		wait := a.blockedUntil.Sub(now)
		a.mu.Unlock()
		return time.Time{}, rateLimitError{retryAfter: wait}
	}
	a.mu.Unlock()

	select {
	case a.verifySem <- struct{}{}:
		defer func() { <-a.verifySem }()
	default:
		return time.Time{}, rateLimitError{retryAfter: time.Second}
	}

	if err := a.verify(password); err != nil {
		a.mu.Lock()
		now = a.now()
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
		a.mu.Unlock()
		return time.Time{}, err
	}

	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return time.Time{}, err
	}
	tok := hex.EncodeToString(raw[:])
	now = a.now()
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
	a.entries[tok] = &sudoEntry{
		password:  bytes.Clone(password),
		createdAt: now,
		expiresAt: exp,
		ctx:       sctx,
		cancel:    scancel,
	}
	a.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    tok,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   isSecureRequest(r),
		MaxAge:   int(sudoMaxTTL.Seconds()),
	})
	return exp, nil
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

package main

import (
	"bufio"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os/exec"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed all:web/dist
var webFS embed.FS

const (
	maxEventSubs    = 32
	maxLogStreams   = 8
	maxPTYSessions  = 8
	refreshCooldown = 2 * time.Second
	secretsCacheTTL = 5 * time.Second
	sseWriteTimeout = 10 * time.Second
)

type versionsCall struct {
	done chan struct{}
	tags []string
	err  error
}

type secretsCall struct {
	done   chan struct{}
	groups []secretGroupDTO
	err    error
}

type server struct {
	hub      *hub
	auth     *authStore
	passkeys *passkeyStore
	mux      *http.ServeMux

	eventsSem    chan struct{}
	logStreamSem chan struct{}
	ptySem       chan struct{}
	previewSem   chan struct{}

	versionsMu     sync.Mutex
	versionsFlight *versionsCall

	secretsMu     sync.Mutex
	secretsCache  []secretGroupDTO
	secretsAt     time.Time
	secretsValid  bool
	secretsGen    uint64
	secretsFlight *secretsCall

	refreshMu   sync.Mutex
	lastRefresh time.Time

	now            func() time.Time
	ptyIdleTimeout time.Duration
	appShow        func(context.Context, string) ([]byte, bool, error)
	secretsRunner  func(context.Context) ([]byte, error)
	versionsRunner func(context.Context, string) ([]string, error)
	pendingRunner  func(context.Context, string) (map[string]string, error)
	logCmd         func(context.Context, query) *exec.Cmd
}

func newServer(cfg config) *server {
	s := &server{
		hub:            newHub(cfg),
		auth:           newAuthStore(),
		passkeys:       newPasskeyStore(defaultPasskeyPath()),
		mux:            http.NewServeMux(),
		eventsSem:      make(chan struct{}, maxEventSubs),
		logStreamSem:   make(chan struct{}, maxLogStreams),
		ptySem:         make(chan struct{}, maxPTYSessions),
		previewSem:     make(chan struct{}, 1),
		now:            time.Now,
		ptyIdleTimeout: 30 * time.Minute,
		appShow: func(ctx context.Context, image string) ([]byte, bool, error) {
			return runInCtx(ctx, 5*time.Minute, nil, maxPreviewBytes, sysBin("citrine-app"), "show", image)
		},
		secretsRunner: func(ctx context.Context) ([]byte, error) {
			return runCtx(ctx, 20*time.Second, look("secrets")...)
		},
		versionsRunner: listVersionsCtx,
		pendingRunner:  readPendingCtx,
		logCmd: func(ctx context.Context, q query) *exec.Cmd {
			return command(ctx, q.args(true)...)
		},
	}
	s.hub.onConfigReload = s.invalidateSecretsCache
	s.routes()
	return s
}

func (s *server) handler() http.Handler {
	return securityHeaders(s.hostProtect(csrfProtect(s.mux)))
}

func (s *server) hostProtect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.hub.mu.RLock()
		tsDNS := s.hub.s.tailnet.val.self.dns
		tsOK := s.hub.s.tailnet.ok
		s.hub.mu.RUnlock()
		if !allowedHost(r.Host, tsDNS, tsOK) {
			writeError(w, http.StatusMisdirectedRequest, "untrusted host header")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		st := s.hub.sudoState()
		if st == sudoFree {
			next(w, r)
			return
		}
		if st != sudoAsks {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error": "authentication required",
				"code":  "auth_required",
			})
			return
		}
		sessCtx, ok, _ := s.auth.session(r, true)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error": "authentication required",
				"code":  "auth_required",
			})
			return
		}
		ctx, cancel := context.WithCancel(r.Context())
		stop := context.AfterFunc(sessCtx, cancel)
		defer func() {
			stop()
			cancel()
		}()
		next(w, r.WithContext(ctx))
	}
}

func (s *server) serve(ctx context.Context, addr string) error {
	if !isLoopbackAddr(addr) {
		return fmt.Errorf("--listen must bind a loopback address (got %q)", addr)
	}
	go s.hub.run(ctx)
	go s.auth.runReaper(ctx, time.Minute)

	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           s.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 16,
	}

	errCh := make(chan error, 1)
	go func() {
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case <-ctx.Done():
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return httpSrv.Shutdown(shutCtx)
	case err := <-errCh:
		return err
	}
}

func (s *server) routes() {
	m := s.mux

	m.HandleFunc("GET /api/sudo/status", s.handleSudoStatus)
	m.HandleFunc("POST /api/sudo/unlock", s.handleSudoUnlock)
	m.HandleFunc("POST /api/sudo/lock", s.handleSudoLock)
	m.HandleFunc("POST /api/passkeys/login/begin", s.handlePasskeysLoginBegin)
	m.HandleFunc("POST /api/passkeys/login/finish", s.handlePasskeysLoginFinish)

	m.HandleFunc("GET /api/state", s.requireAuth(s.handleState))
	m.HandleFunc("GET /api/events", s.requireAuth(s.handleEvents))
	m.HandleFunc("GET /api/system/versions", s.requireAuth(s.handleSystemVersions))
	m.HandleFunc("GET /api/secrets", s.requireAuth(s.handleSecretsList))
	m.HandleFunc("GET /api/passkeys", s.requireAuth(s.handlePasskeysList))
	m.HandleFunc("POST /api/passkeys/register/begin", s.requireAuth(s.handlePasskeysRegisterBegin))
	m.HandleFunc("POST /api/passkeys/register/finish", s.requireAuth(s.handlePasskeysRegisterFinish))
	m.HandleFunc("POST /api/passkeys/delete", s.requireAuth(s.handlePasskeysDelete))
	m.HandleFunc("GET /api/logs/sources", s.requireAuth(s.handleLogsSources))
	m.HandleFunc("GET /api/logs/stream", s.requireAuth(s.handleLogsStream))
	m.HandleFunc("GET /api/terminal/ws", s.requireAuth(s.handleTerminalWS))

	m.HandleFunc("POST /api/refresh", s.requireAuth(s.handleRefresh))
	m.HandleFunc("POST /api/containers/action", s.requireAuth(s.handleContainerAction))
	m.HandleFunc("POST /api/containers/update-all", s.requireAuth(s.handleContainersUpdateAll))
	m.HandleFunc("POST /api/containers/check", s.requireAuth(s.handleContainersCheck))
	m.HandleFunc("POST /api/apps/preview", s.requireAuth(s.handleAppPreview))
	m.HandleFunc("POST /api/apps/install", s.requireAuth(s.handleAppInstall))
	m.HandleFunc("POST /api/apps/remove", s.requireAuth(s.handleAppRemove))
	m.HandleFunc("POST /api/services/action", s.requireAuth(s.handleServiceAction))
	m.HandleFunc("POST /api/storage/scrub", s.requireAuth(s.handleStorageScrub))
	m.HandleFunc("POST /api/storage/heal", s.requireAuth(s.handleStorageHeal))
	m.HandleFunc("POST /api/storage/adopt", s.requireAuth(s.handleStorageAdopt))
	m.HandleFunc("POST /api/backups/run", s.requireAuth(s.handleBackupsRun))
	m.HandleFunc("POST /api/backups/restore", s.requireAuth(s.handleBackupsRestore))
	m.HandleFunc("POST /api/system/update", s.requireAuth(s.handleSystemUpdate))
	m.HandleFunc("POST /api/system/check", s.requireAuth(s.handleSystemCheck))
	m.HandleFunc("POST /api/system/rebase", s.requireAuth(s.handleSystemRebase))
	m.HandleFunc("POST /api/system/rollback", s.requireAuth(s.handleSystemRollback))
	m.HandleFunc("POST /api/system/reboot", s.requireAuth(s.handleSystemReboot))
	m.HandleFunc("POST /api/system/poweroff", s.requireAuth(s.handleSystemPoweroff))
	m.HandleFunc("POST /api/system/first-boot", s.requireAuth(s.handleSystemFirstBoot))
	m.HandleFunc("POST /api/secrets/set", s.requireAuth(s.handleSecretsSet))
	m.HandleFunc("POST /api/secrets/unset", s.requireAuth(s.handleSecretsUnset))

	dist, _ := fs.Sub(webFS, "web/dist")
	m.Handle("/", spaHandler(dist))
}

type tailscaleUserDTO struct {
	Login      string `json:"login,omitempty"`
	Name       string `json:"name,omitempty"`
	ProfilePic string `json:"profilePic,omitempty"`
}

func tailscaleUser(r *http.Request) *tailscaleUserDTO {
	if !isLoopbackRemote(r) {
		return nil
	}
	login := r.Header.Get("Tailscale-User-Login")
	name := r.Header.Get("Tailscale-User-Name")
	pic := r.Header.Get("Tailscale-User-Profile-Pic")
	if login == "" && name == "" {
		return nil
	}
	return &tailscaleUserDTO{Login: login, Name: name, ProfilePic: pic}
}

func (s *server) handleState(w http.ResponseWriter, r *http.Request) {
	tab := r.URL.Query().Get("tab")
	if tab == "" {
		tab = "overview"
	}
	win, _ := validWindow(r.URL.Query().Get("window"))
	bots := r.URL.Query().Get("bots") == "1" || r.URL.Query().Get("bots") == "true"

	authed, sessExp, sudoOK, sudoExp := s.auth.peekFull(r)
	snap := s.hub.viewFor(tab, win, bots)
	_, _, pkSupported := s.webAuthnContext(r)
	res := struct {
		stateDTO
		SudoUnlocked     bool              `json:"sudoUnlocked"`
		SudoExpiresAt    *time.Time        `json:"sudoExpiresAt,omitempty"`
		SessionExpiresAt *time.Time        `json:"sessionExpiresAt,omitempty"`
		PasskeyCount     int               `json:"passkeyCount"`
		PasskeySupported bool              `json:"passkeySupported"`
		TailscaleUser    *tailscaleUserDTO `json:"tailscaleUser,omitempty"`
	}{
		stateDTO:         snap,
		SudoUnlocked:     snap.Meta.SudoMode == "free" || (snap.Meta.SudoMode == "asks" && sudoOK),
		SudoExpiresAt:    optTime(sudoExp),
		SessionExpiresAt: optTime(sessExp),
		PasskeyCount:     s.passkeys.count(),
		PasskeySupported: pkSupported,
		TailscaleUser:    tailscaleUser(r),
	}
	if !authed {
		res.SessionExpiresAt = nil
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *server) handleEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	select {
	case s.eventsSem <- struct{}{}:
		defer func() { <-s.eventsSem }()
	default:
		writeError(w, http.StatusTooManyRequests, "too many active event streams")
		return
	}

	tab := r.URL.Query().Get("tab")
	if tab == "" {
		tab = "overview"
	}
	win, _ := validWindow(r.URL.Query().Get("window"))
	bots := r.URL.Query().Get("bots") == "1" || r.URL.Query().Get("bots") == "true"

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)
	sub, unsub := s.hub.subscribe(tab, win, bots)
	defer unsub()

	if b, err := json.Marshal(s.hub.viewFor(tab, win, bots)); err == nil {
		if err := writeSSEEvent(w, rc, flusher, "state", b); err != nil {
			return
		}
	}

	keepalive := time.NewTicker(25 * time.Second)
	defer keepalive.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-keepalive.C:
			if err := writeSSERaw(w, rc, flusher, ": ping\n\n"); err != nil {
				return
			}
		case msg := <-sub.ch:
			if err := writeSSEEvent(w, rc, flusher, msg.event, msg.data); err != nil {
				return
			}
		}
	}
}

type logEntryDTO struct {
	At     time.Time `json:"at"`
	Prio   int       `json:"prio"`
	Source string    `json:"source"`
	Msg    string    `json:"msg"`
}

func (s *server) handleLogsStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	unit := r.URL.Query().Get("unit")
	if unit != "" && !unitNameRe.MatchString(unit) {
		writeError(w, http.StatusBadRequest, "invalid unit")
		return
	}
	select {
	case s.logStreamSem <- struct{}{}:
		defer func() { <-s.logStreamSem }()
	default:
		writeError(w, http.StatusTooManyRequests, "too many active log streams")
		return
	}

	user := r.URL.Query().Get("user") == "1" || r.URL.Query().Get("user") == "true"
	prio, _ := strconv.Atoi(r.URL.Query().Get("prio"))
	if prio != 0 && prio != 3 && prio != 4 {
		prio = 0
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	q := query{user: user, unit: unit, prio: prio, lines: 600}
	cmd := s.logCmd(ctx, q)
	out, err := cmd.StdoutPipe()
	if err != nil {
		_ = writeSSE(w, rc, flusher, "error", map[string]string{"error": errText(err)})
		return
	}
	if err := cmd.Start(); err != nil {
		_ = writeSSE(w, rc, flusher, "error", map[string]string{"error": errText(explain(cmd.Args, err, "", ctx.Err()))})
		return
	}
	defer func() {
		cancel()
		_ = cmd.Wait()
	}()

	linesCh := make(chan logEntryDTO, 512)
	scanErr := make(chan error, 1)
	go func() {
		defer close(linesCh)
		sc := bufio.NewScanner(out)
		sc.Buffer(make([]byte, 64*1024), 2*1024*1024)
		for sc.Scan() {
			e, ok := parseEntry(sc.Bytes())
			if !ok {
				continue
			}
			if prio > 0 && e.prio > prio {
				continue
			}
			select {
			case linesCh <- logEntryDTO{At: e.at, Prio: e.prio, Source: e.source, Msg: e.msg}:
			case <-ctx.Done():
				return
			}
		}
		scanErr <- sc.Err()
	}()

	var batch []logEntryDTO
	flushTick := time.NewTicker(80 * time.Millisecond)
	keepalive := time.NewTicker(25 * time.Second)
	defer flushTick.Stop()
	defer keepalive.Stop()

	sentReady := false
	flush := func() bool {
		if len(batch) > 0 {
			if err := writeSSE(w, rc, flusher, "entries", batch); err != nil {
				return false
			}
			batch = batch[:0]
			sentReady = true
		} else if !sentReady {
			if err := writeSSE(w, rc, flusher, "entries", []logEntryDTO{}); err != nil {
				return false
			}
			sentReady = true
		}
		return true
	}

	for {
		select {
		case <-ctx.Done():
			return
		case e, ok := <-linesCh:
			if !ok {
				if !flush() {
					return
				}
				if err := <-scanErr; err != nil && ctx.Err() == nil {
					_ = writeSSE(w, rc, flusher, "error", map[string]string{"error": errText(err)})
				}
				return
			}
			batch = append(batch, e)
			if len(batch) >= 200 {
				if !flush() {
					return
				}
			}
		case <-flushTick.C:
			if len(batch) > 0 || !sentReady {
				if !flush() {
					return
				}
			}
		case <-keepalive.C:
			if err := writeSSERaw(w, rc, flusher, ": ping\n\n"); err != nil {
				return
			}
		}
	}
}

func writeSSERaw(w http.ResponseWriter, rc *http.ResponseController, flusher http.Flusher, raw string) error {
	_ = rc.SetWriteDeadline(time.Now().Add(sseWriteTimeout))
	defer func() { _ = rc.SetWriteDeadline(time.Time{}) }()
	if _, err := io.WriteString(w, raw); err != nil {
		return err
	}
	flusher.Flush()
	return nil
}

func writeSSEEvent(w http.ResponseWriter, rc *http.ResponseController, flusher http.Flusher, event string, data []byte) error {
	return writeSSERaw(w, rc, flusher, fmt.Sprintf("event: %s\ndata: %s\n\n", event, data))
}

func writeSSE(w http.ResponseWriter, rc *http.ResponseController, flusher http.Flusher, event string, payload any) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return writeSSEEvent(w, rc, flusher, event, b)
}

func spaHandler(dist fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(dist))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "not found")
			return
		}
		cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if cleanPath == "" {
			cleanPath = "index.html"
		}
		if f, err := dist.Open(cleanPath); err == nil {
			st, _ := f.Stat()
			_ = f.Close()
			if st != nil && !st.IsDir() {
				if strings.HasPrefix(cleanPath, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				fileServer.ServeHTTP(w, r)
				return
			}
		}
		data, err := fs.ReadFile(dist, "index.html")
		if err != nil {
			http.Error(w, "dashboard web assets not built", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(data)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

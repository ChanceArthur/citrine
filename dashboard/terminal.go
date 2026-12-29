package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"github.com/creack/pty"
)

const ptyDrainTimeout = 200 * time.Millisecond

type termControl struct {
	Type string `json:"type"`
	Cols int    `json:"cols,omitempty"`
	Rows int    `json:"rows,omitempty"`
}

func (s *server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !checkSameOrigin(r, false) {
		writeError(w, http.StatusForbidden, "cross-origin websocket blocked")
		return
	}
	kind := r.URL.Query().Get("kind")
	name := r.URL.Query().Get("name")
	cols := clamp(atoiDefault(r.URL.Query().Get("cols"), 120), 20, 400)
	rows := clamp(atoiDefault(r.URL.Query().Get("rows"), 32), 5, 200)

	if kind == "agy" && !agyInstalled() && r.URL.Query().Get("install") != "1" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "agy is not installed; confirm installation to continue",
			"code":  "agy_install_required",
		})
		return
	}

	cmd, err := s.terminalCommand(kind, name)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	select {
	case s.ptySem <- struct{}{}:
		defer func() { <-s.ptySem }()
	default:
		writeError(w, http.StatusTooManyRequests, "too many active terminal sessions")
		return
	}

	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1 << 20)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{
		Rows: uint16(rows),
		Cols: uint16(cols),
	})
	if err != nil {
		sendTermJSON(ctx, conn, map[string]any{"type": "error", "message": errText(err)})
		conn.Close(websocket.StatusInternalError, "pty start failed")
		return
	}

	var (
		procMu    sync.Mutex
		reaped    bool
		closeOnce sync.Once
		cleanOnce sync.Once
	)
	closePTY := func() {
		closeOnce.Do(func() {
			_ = ptmx.Close()
		})
	}
	signalGroup := func(sig syscall.Signal) {
		procMu.Lock()
		defer procMu.Unlock()
		if !reaped && cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, sig)
		}
	}
	cleanup := func() {
		cleanOnce.Do(func() {
			closePTY()
			signalGroup(syscall.SIGHUP)
		})
	}
	defer cleanup()

	activity := make(chan struct{}, 1)
	touch := func() {
		select {
		case activity <- struct{}{}:
		default:
		}
	}

	idleTimeout := s.ptyIdleTimeout
	go func() {
		idle := time.NewTimer(idleTimeout)
		defer idle.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-activity:
				if !idle.Stop() {
					select {
					case <-idle.C:
					default:
					}
				}
				idle.Reset(idleTimeout)
			case <-idle.C:
				cancel()
				return
			}
		}
	}()

	go func() {
		tick := time.NewTicker(30 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				pctx, pcancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Ping(pctx)
				pcancel()
				if err != nil {
					cancel()
					return
				}
			}
		}
	}()

	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		buf := make([]byte, 32*1024)
		for {
			n, rerr := ptmx.Read(buf)
			if n > 0 {
				touch()
				if werr := conn.Write(ctx, websocket.MessageBinary, buf[:n]); werr != nil {
					cancel()
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	wsDone := make(chan struct{})
	go func() {
		defer close(wsDone)
		for {
			typ, data, rerr := conn.Read(ctx)
			if rerr != nil {
				cancel()
				return
			}
			touch()
			switch typ {
			case websocket.MessageBinary:
				if _, werr := ptmx.Write(data); werr != nil {
					cancel()
					return
				}
			case websocket.MessageText:
				var ctrl termControl
				if json.Unmarshal(data, &ctrl) == nil && ctrl.Type == "resize" {
					_ = pty.Setsize(ptmx, &pty.Winsize{
						Rows: uint16(clamp(ctrl.Rows, 5, 200)),
						Cols: uint16(clamp(ctrl.Cols, 20, 400)),
					})
				}
			}
		}
	}()

	waitDone := make(chan error, 1)
	go func() {
		err := cmd.Wait()
		procMu.Lock()
		reaped = true
		procMu.Unlock()
		waitDone <- err
	}()

	select {
	case err := <-waitDone:
		select {
		case <-readDone:
		case <-time.After(ptyDrainTimeout):
			closePTY()
			select {
			case <-readDone:
			case <-time.After(200 * time.Millisecond):
			}
		}
		code := 0
		msg := ""
		if err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				code = exit.ExitCode()
				if kind == "container" && (code == 126 || code == 127) {
					msg = name + " has no shell"
				} else if code > 128 && code <= 192 {
					msg = "session ended"
				} else {
					msg = errText(err)
				}
			} else if !errors.Is(err, io.EOF) {
				code = 1
				msg = errText(err)
			}
		}
		if kind == "agy" {
			s.hub.broadcastState()
		}
		sendTermJSON(context.Background(), conn, map[string]any{"type": "exit", "code": code, "message": msg})
		_ = conn.Close(websocket.StatusNormalClosure, "process exited")
	case <-ctx.Done():
		cleanup()
		select {
		case <-waitDone:
		case <-time.After(2 * time.Second):
			signalGroup(syscall.SIGKILL)
			select {
			case <-waitDone:
			case <-time.After(time.Second):
			}
		}
	}
}

func (s *server) terminalCommand(kind, name string) (*exec.Cmd, error) {
	home, _ := os.UserHomeDir()
	env := append(os.Environ(),
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"LC_ALL=C.UTF-8",
	)
	switch kind {
	case "host":
		sh := os.Getenv("SHELL")
		if sh == "" || !filepath.IsAbs(sh) {
			sh = "/bin/bash"
		}
		cmd := exec.Command(sh)
		cmd.Env = env
		if home != "" {
			cmd.Dir = home
		}
		return cmd, nil

	case "agy":
		cmd := exec.Command(sysBin("agy"))
		cmd.Env = env
		if home != "" {
			cmd.Dir = home
		}
		return cmd, nil

	case "container":
		if name == "" {
			return nil, errors.New("container name is required")
		}
		s.hub.mu.RLock()
		var ok, running bool
		for _, ct := range s.hub.containersLocked() {
			if ct.q.name == name {
				ok, running = true, ct.running
				break
			}
		}
		s.hub.mu.RUnlock()
		if !ok {
			return nil, errors.New("unknown container")
		}
		if !running {
			return nil, errors.New(name + " isn't running")
		}
		cmd := exec.Command(sysBin("podman"), "exec", "-it", "--detach-keys=", "--", name,
			"/bin/sh", "-c", "if command -v bash >/dev/null 2>&1; then bash; else /bin/sh; fi; exit 0")
		cmd.Env = env
		return cmd, nil

	default:
		return nil, errors.New("unknown terminal kind")
	}
}

func sendTermJSON(ctx context.Context, conn *websocket.Conn, payload any) {
	b, err := json.Marshal(payload)
	if err != nil {
		return
	}
	wctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	_ = conn.Write(wctx, websocket.MessageText, b)
}

func atoiDefault(s string, def int) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return def
	}
	return n
}

package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	maxPasswordBytes  = 1024
	maxCmdOutputBytes = 4 << 20
	maxPreviewBytes   = 2 << 20
)

var (
	errMissing  = errors.New("not installed here")
	errPassword = errors.New("sudo wants a password")
)

var sysBinDirs = []string{"/usr/bin", "/bin", "/usr/sbin", "/sbin"}

func sysBin(name string) string {
	if filepath.IsAbs(name) {
		return name
	}
	for _, dir := range sysBinDirs {
		p := filepath.Join(dir, name)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return name
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if l.limit <= 0 {
		return l.buf.Write(p)
	}
	rem := l.limit - l.buf.Len()
	if rem <= 0 {
		if len(p) > 0 {
			l.truncated = true
		}
		return len(p), nil
	}
	if len(p) > rem {
		l.truncated = true
		_, _ = l.buf.Write(p[:rem])
		return len(p), nil
	}
	return l.buf.Write(p)
}

func (l *limitedBuffer) Bytes() []byte  { return l.buf.Bytes() }
func (l *limitedBuffer) String() string { return l.buf.String() }

type cmdError struct {
	name   string
	code   int
	stderr string
}

func (e *cmdError) Error() string {
	msg := strings.TrimSpace(e.stderr)
	if i := strings.LastIndex(msg, "\n"); i >= 0 {
		msg = strings.TrimSpace(msg[i+1:])
	}
	if msg == "" {
		return fmt.Sprintf("%s exited %d", e.name, e.code)
	}
	return msg
}

var geteuid = os.Geteuid

func asRoot(args ...string) []string {
	if geteuid() == 0 {
		return args
	}
	return append([]string{sysBin("sudo"), "-n", "--"}, args...)
}

func asRootWithPassword(args ...string) []string {
	if geteuid() == 0 {
		return args
	}
	return append([]string{sysBin("sudo"), "-k", "-S", "-p", "", "--"}, args...)
}

func asRootWithAskpass(args ...string) []string {
	if geteuid() == 0 {
		return args
	}
	return append([]string{sysBin("sudo"), "-k", "-A", "--"}, args...)
}

func look(what ...string) []string {
	return asRoot(append([]string{libexec + "/look"}, what...)...)
}

func command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Env = append(os.Environ(), "LC_ALL=C.UTF-8")
	return cmd
}

func run(timeout time.Duration, args ...string) ([]byte, error) {
	return runCtx(context.Background(), timeout, args...)
}

func runCtx(parent context.Context, timeout time.Duration, args ...string) ([]byte, error) {
	out, _, err := runInCtx(parent, timeout, nil, maxCmdOutputBytes, args...)
	return out, err
}

func runIn(timeout time.Duration, stdin string, args ...string) ([]byte, error) {
	var in []byte
	if stdin != "" {
		in = []byte(stdin)
	}
	out, _, err := runInCtx(context.Background(), timeout, in, maxCmdOutputBytes, args...)
	return out, err
}

func runInCtx(parent context.Context, timeout time.Duration, stdin []byte, maxOut int, args ...string) ([]byte, bool, error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	cmd := command(ctx, args...)
	stdout := &limitedBuffer{limit: maxOut}
	stderr := &limitedBuffer{limit: maxOut}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if len(stdin) > 0 {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	err := cmd.Run()
	return stdout.Bytes(), stdout.truncated, explain(args, err, stderr.String(), ctx.Err())
}

func verifySudoPassword(pw []byte) error {
	if len(pw) == 0 || len(pw) > maxPasswordBytes || bytes.IndexAny(pw, "\r\n\x00") >= 0 {
		return errors.New("enter a valid password")
	}
	pwLine := make([]byte, len(pw)+1)
	copy(pwLine, pw)
	pwLine[len(pw)] = '\n'
	defer clear(pwLine)

	_, _, err := runInCtx(context.Background(), 30*time.Second, pwLine, 64<<10, sysBin("sudo"), "-k", "-S", "-p", "", "-v")
	if err != nil {
		if errors.Is(err, errPassword) {
			return errors.New("incorrect password")
		}
		return err
	}
	return nil
}

type askpassSession struct {
	dir     string
	path    string
	ln      net.Listener
	pw      []byte
	done    chan struct{}
	closeMu sync.Once
}

func startAskpass(password []byte) (*askpassSession, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	base := os.Getenv("XDG_RUNTIME_DIR")
	if base != "" {
		if st, err := os.Stat(base); err != nil || !st.IsDir() {
			base = ""
		}
	}
	if base == "" {
		base = os.TempDir()
	}
	dir, err := os.MkdirTemp(base, "citrine-ap-*")
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	sockPath := filepath.Join(dir, "sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	if err := os.Chmod(sockPath, 0o600); err != nil {
		_ = ln.Close()
		_ = os.RemoveAll(dir)
		return nil, err
	}
	askpassPath := filepath.Join(dir, "citrine-askpass")
	if err := os.Symlink(exe, askpassPath); err != nil {
		_ = ln.Close()
		_ = os.RemoveAll(dir)
		return nil, err
	}

	s := &askpassSession{
		dir:  dir,
		path: askpassPath,
		ln:   ln,
		pw:   bytes.Clone(password),
		done: make(chan struct{}),
	}
	uid := uint32(os.Getuid())
	go func() {
		defer close(s.done)
		defer clear(s.pw)
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			uc, ok := conn.(*net.UnixConn)
			if !ok {
				_ = conn.Close()
				continue
			}
			raw, err := uc.SyscallConn()
			if err != nil {
				_ = conn.Close()
				continue
			}
			var cred *syscall.Ucred
			var credErr error
			_ = raw.Control(func(fd uintptr) {
				cred, credErr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
			})
			if credErr != nil || cred == nil || cred.Uid != uid {
				_ = conn.Close()
				continue
			}
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			line := make([]byte, len(s.pw)+1)
			copy(line, s.pw)
			line[len(s.pw)] = '\n'
			_, _ = conn.Write(line)
			clear(line)
			_ = conn.Close()
			_ = ln.Close()
			return
		}
	}()
	return s, nil
}

func (s *askpassSession) Close() {
	if s == nil {
		return
	}
	s.closeMu.Do(func() {
		_ = s.ln.Close()
		<-s.done
		clear(s.pw)
		s.pw = nil
		_ = os.RemoveAll(s.dir)
	})
}

func runAskpass(arg0 string) int {
	p := os.Getenv("SUDO_ASKPASS")
	if p == "" {
		p = arg0
	}
	sockPath := filepath.Join(filepath.Dir(p), "sock")
	conn, err := net.DialTimeout("unix", sockPath, 5*time.Second)
	if err != nil {
		return 1
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	buf, err := io.ReadAll(io.LimitReader(conn, maxPasswordBytes+2))
	defer clear(buf)
	if err != nil || len(buf) == 0 {
		return 1
	}
	if _, err := os.Stdout.Write(buf); err != nil {
		return 1
	}
	return 0
}

func explain(args []string, err error, stderr string, ctxErr error) error {
	if err == nil {
		return nil
	}
	name := cmdName(args)
	if errors.Is(ctxErr, context.DeadlineExceeded) {
		return fmt.Errorf("%s took too long", name)
	}
	if errors.Is(err, exec.ErrNotFound) {
		return fmt.Errorf("%s: %w", args[0], errMissing)
	}
	if len(args) > 0 && filepath.Base(args[0]) == "sudo" {
		low := strings.ToLower(stderr)
		if strings.Contains(low, "a password is required") ||
			strings.Contains(low, "a terminal is required") ||
			strings.Contains(low, "sorry, try again") ||
			strings.Contains(low, "incorrect password") ||
			strings.Contains(low, "no password was provided") ||
			strings.Contains(low, "unable to read password") {
			return errPassword
		}
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		if exit.ExitCode() == 127 && strings.Contains(stderr, "command not found") {
			return fmt.Errorf("%s: %w", name, errMissing)
		}
		return &cmdError{name: name, code: exit.ExitCode(), stderr: stderr}
	}
	return err
}

func cmdName(args []string) string {
	if len(args) == 0 {
		return ""
	}
	if filepath.Base(args[0]) == "sudo" {
		rest := args[1:]
		for len(rest) > 0 && strings.HasPrefix(rest[0], "-") && rest[0] != "--" {
			if rest[0] == "-p" && len(rest) > 1 {
				rest = rest[2:]
				continue
			}
			rest = rest[1:]
		}
		if len(rest) > 0 && rest[0] == "--" {
			rest = rest[1:]
		}
		if len(rest) > 0 && !strings.HasPrefix(rest[0], "-") {
			args = rest
		}
	}
	if filepath.Base(args[0]) == "look" && len(args) > 1 {
		return args[1]
	}
	return filepath.Base(args[0])
}

func lines(b []byte) []string {
	var out []string
	for l := range strings.SplitSeq(strings.TrimRight(string(b), "\n"), "\n") {
		if strings.TrimSpace(l) != "" {
			out = append(out, l)
		}
	}
	return out
}

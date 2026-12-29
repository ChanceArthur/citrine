package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type spec struct {
	key   string
	title string
	argv  []string
	unit  string
	user  bool
	root  bool
	stdin string
	done  string
	after []kind
	delay bool
}

type logLine struct {
	At     time.Time `json:"at"`
	Prio   int       `json:"prio"`
	Source string    `json:"source,omitempty"`
	Text   string    `json:"text"`
}

type task struct {
	mu      sync.Mutex
	id      int
	spec    spec
	lines   []logLine
	started time.Time
	ended   time.Time
	err     error
	running bool
}

func (t *task) appendLine(l logLine) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.lines = append(t.lines, l)
	if len(t.lines) > 4000 {
		t.lines = t.lines[len(t.lines)-4000:]
	}
}

func (t *task) finish(err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.running = false
	t.ended = time.Now()
	t.err = err
}

func (t *task) took() time.Duration {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.running {
		return time.Since(t.started)
	}
	return t.ended.Sub(t.started)
}

func (t *task) snapshot() taskDTO {
	t.mu.Lock()
	defer t.mu.Unlock()
	lines := make([]logLine, len(t.lines))
	copy(lines, t.lines)
	took := time.Since(t.started)
	if !t.running {
		took = t.ended.Sub(t.started)
	}
	var errStr string
	if t.err != nil {
		errStr = errText(t.err)
	}
	var endedAt *time.Time
	if !t.ended.IsZero() {
		et := t.ended
		endedAt = &et
	}
	last := ""
	for i := len(lines) - 1; i >= 0; i-- {
		if s := strings.TrimSpace(lines[i].Text); s != "" {
			last = s
			break
		}
	}
	return taskDTO{
		ID:      t.id,
		Key:     t.spec.key,
		Title:   t.spec.title,
		Running: t.running,
		Started: t.started,
		Ended:   endedAt,
		TookMs:  took.Milliseconds(),
		Error:   errStr,
		Last:    last,
		Lines:   lines,
	}
}

const maxTaskOutputBytes = 1 << 20

type sudoAuthMode int

const (
	sudoNone sudoAuthMode = iota
	sudoStdin
	sudoAskpass
)

func transient(name, title string, user bool, argv ...string) ([]string, string) {
	unit := fmt.Sprintf("dashboard-%s-%d.service", name, time.Now().Unix())
	cmd := []string{sysBin("systemd-run")}
	if user {
		cmd = append(cmd, "--user")
	}
	cmd = append(cmd, "--wait", "--quiet", "--collect", "--unit="+unit, "--description="+title+" (dashboard)", "--")
	return append(cmd, argv...), unit
}

func (s spec) command(mode sudoAuthMode) *exec.Cmd {
	argv := s.argv
	if s.root {
		switch mode {
		case sudoAskpass:
			argv = asRootWithAskpass(argv...)
		case sudoStdin:
			argv = asRootWithPassword(argv...)
		default:
			argv = asRoot(argv...)
		}
	}
	cmd := command(context.Background(), argv...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd
}

func executeTask(ctx context.Context, t *task, stdin string, password []byte, sudoFree bool, onLine func(int, logLine), onEnd func(int, error)) {
	defer clear(password)
	var mu sync.Mutex
	emit := func(l logLine) {
		mu.Lock()
		defer mu.Unlock()
		t.appendLine(l)
		if onLine != nil {
			onLine(t.id, l)
		}
	}

	s := t.spec
	usePassword := s.root && geteuid() != 0 && !sudoFree

	if s.delay {
		select {
		case <-time.After(800 * time.Millisecond):
		case <-ctx.Done():
		}
	}

	var followDone chan struct{}
	stopFollow := func() {}
	defer func() { stopFollow() }()
	if s.unit != "" {
		args := []string{sysBin("journalctl"), "-f", "-o", "json", "-n", "all", "--no-pager",
			"--since", "@" + strconv.FormatInt(time.Now().Unix()-1, 10), "--unit=" + s.unit}
		if s.user {
			args = append(args[:1], append([]string{"--user"}, args[1:]...)...)
		}
		fctx, cancel := context.WithCancel(ctx)
		stopFollow = cancel
		follow := command(fctx, args...)
		if out, err := follow.StdoutPipe(); err == nil && follow.Start() == nil {
			followDone = make(chan struct{})
			go func() {
				defer close(followDone)
				sc := bufio.NewScanner(out)
				sc.Buffer(make([]byte, 64*1024), 1024*1024)
				for sc.Scan() {
					if e, ok := parseEntry(sc.Bytes()); ok && e.msg != "" {
						emit(logLine{At: e.at, Prio: e.prio, Source: e.source, Text: e.msg})
					}
				}
				_ = follow.Wait()
			}()
		} else {
			cancel()
			stopFollow = func() {}
		}
	}

	var cmd *exec.Cmd
	var pwLine []byte
	switch {
	case usePassword && stdin != "":
		ap, err := startAskpass(password)
		clear(password)
		if err != nil {
			emit(logLine{At: time.Now(), Prio: 3, Text: clean(err.Error())})
			t.finish(err)
			if onEnd != nil {
				onEnd(t.id, err)
			}
			return
		}
		defer ap.Close()
		cmd = s.command(sudoAskpass)
		cmd.Env = append(cmd.Env, "SUDO_ASKPASS="+ap.path)
		cmd.Stdin = strings.NewReader(stdin)
	case usePassword:
		pwLine = make([]byte, len(password)+1)
		copy(pwLine, password)
		pwLine[len(password)] = '\n'
		clear(password)
		defer clear(pwLine)
		cmd = s.command(sudoStdin)
		cmd.Stdin = bytes.NewReader(pwLine)
	case stdin != "":
		clear(password)
		cmd = s.command(sudoNone)
		cmd.Stdin = strings.NewReader(stdin)
	default:
		clear(password)
		cmd = s.command(sudoNone)
	}

	stdout := &limitedBuffer{limit: maxTaskOutputBytes}
	stderr := &limitedBuffer{limit: maxTaskOutputBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	err := cmd.Run()
	clear(pwLine)
	err = explain(cmd.Args, err, stderr.String(), nil)

	if followDone != nil {
		select {
		case <-time.After(900 * time.Millisecond):
		case <-ctx.Done():
		}
		stopFollow()
		<-followDone
	}
	for _, l := range lines(stdout.Bytes()) {
		emit(logLine{At: time.Now(), Prio: 6, Text: clean(l)})
	}
	stderrPrio := 6
	if err != nil {
		stderrPrio = 3
	}
	for _, l := range lines(stderr.Bytes()) {
		emit(logLine{At: time.Now(), Prio: stderrPrio, Text: clean(l)})
	}
	if stdout.truncated || stderr.truncated {
		emit(logLine{At: time.Now(), Prio: 4, Text: "… output truncated"})
	}
	t.finish(err)
	if onEnd != nil {
		onEnd(t.id, err)
	}
}

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/term"
)

func main() {
	if len(os.Args) > 0 && filepath.Base(os.Args[0]) == "citrine-askpass" {
		os.Exit(runAskpass(os.Args[0]))
	}

	setup := flag.Bool("setup", false, "run the setup screen, and nothing else")
	tail := flag.Bool("visits", false, "write the site's visits to stdout, from the shield Worker's tail, and nothing else")
	listen := flag.String("listen", defaultListen, "address to serve the web dashboard on")
	flag.Parse()

	cfg := loadConfig()
	if *tail {
		os.Exit(runVisits(cfg))
	}
	prepareEnv(cfg["TIMEZONE"])

	if *setup {
		if !term.IsTerminal(os.Stdin.Fd()) || !term.IsTerminal(os.Stdout.Fd()) {
			fmt.Fprintln(os.Stderr, "dashboard: setup needs a terminal — try ssh -t")
			os.Exit(2)
		}
		if !setupPending() {
			fmt.Fprintln(os.Stderr, "dashboard: setup has already finished")
			os.Exit(1)
		}
		if _, err := tea.NewProgram(newSetup()).Run(); err != nil {
			fmt.Fprintln(os.Stderr, "dashboard:", err)
			os.Exit(1)
		}
		return
	}

	if err := checkServerStart(*listen); err != nil {
		fmt.Fprintln(os.Stderr, "dashboard:", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()

	srv := newServer(cfg)
	if err := srv.serve(ctx, *listen); err != nil {
		fmt.Fprintln(os.Stderr, "dashboard:", err)
		os.Exit(1)
	}
}

func checkServerStart(listen string) error {
	if setupPending() {
		return errors.New("setup is still pending — run dashboard --setup first")
	}
	if !isLoopbackAddr(listen) {
		return fmt.Errorf("--listen must bind a loopback address (got %q)", listen)
	}
	return nil
}

func prepareEnv(tz string) {
	if loc, err := time.LoadLocation(tz); tz != "" && err == nil {
		time.Local = loc
		os.Setenv("TZ", tz)
	}
	uid := strconv.Itoa(os.Getuid())
	if os.Getenv("XDG_RUNTIME_DIR") == "" {
		os.Setenv("XDG_RUNTIME_DIR", "/run/user/"+uid)
	}
	if os.Getenv("DBUS_SESSION_BUS_ADDRESS") == "" {
		os.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/"+uid+"/bus")
	}
	os.Setenv("SYSTEMD_COLORS", "0")
	os.Setenv("SYSTEMD_PAGER", "")
}

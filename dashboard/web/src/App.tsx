import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, AuthRequiredError, apiGet, apiPost, setAuthLostHandler } from "./api";
import { elapsedMs, spanSec } from "./format";
import {
  AuthStatusDTO,
  Level,
  LogLine,
  LogSourceDTO,
  StateDTO,
  SudoMode,
  TabId,
  TailscaleUser,
  TaskDTO,
  TerminalSpec,
  ToastItem,
  WindowId,
} from "./types";
import {
  CitrineMark,
  IconHelp,
  IconList,
  IconMoon,
  IconRefresh,
  IconSparkles,
  IconSun,
  IconTerminal,
  IconUnlock,
} from "./components/Icons";
import { LoginView } from "./components/LoginView";
import { ConfirmModal, HelpModal } from "./components/Modal";
import { TasksDrawer } from "./components/TasksDrawer";
const TerminalDrawer = lazy(() =>
  import("./components/TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })),
);
import { Dot, LoadingState, Spinner } from "./components/Widgets";
import { OverviewTab } from "./tabs/OverviewTab";
import { ContainersTab } from "./tabs/ContainersTab";
import { ServicesTab } from "./tabs/ServicesTab";
import { StorageTab } from "./tabs/StorageTab";
import { BackupsTab } from "./tabs/BackupsTab";
import { SystemTab } from "./tabs/SystemTab";
import { NetworkTab } from "./tabs/NetworkTab";
import { AllowedTab } from "./tabs/AllowedTab";
import { BlockedTab } from "./tabs/BlockedTab";
import { LogsTab } from "./tabs/LogsTab";

type AuthState = "loading" | "unauthenticated" | "authenticated";
type AuthChannelMsg = { type: "login" | "logout" | "refresh" };

const AUTH_CHANNEL = "citrine-auth";

const ALL_TABS: { id: TabId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "containers", label: "Containers" },
  { id: "services", label: "Services" },
  { id: "storage", label: "Storage" },
  { id: "backups", label: "Backups" },
  { id: "system", label: "System" },
  { id: "network", label: "Network" },
  { id: "allowed", label: "Allowed" },
  { id: "blocked", label: "Blocked" },
  { id: "logs", label: "Logs" },
];

function initialTab(): TabId {
  const hash = window.location.hash.replace(/^#\/?/, "");
  const found = ALL_TABS.find((t) => t.id === hash);
  return found ? found.id : "overview";
}

function initialTheme(): "dark" | "light" {
  const saved = window.localStorage.getItem("citrine-theme");
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function openAuthChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(AUTH_CHANNEL);
  } catch {
    return null;
  }
}

export function App() {
  const [theme, setTheme] = useState<"dark" | "light">(initialTheme);
  const [authState, setAuthState] = useState<AuthState>("loading");
  const [authMode, setAuthMode] = useState<SudoMode>("unknown");
  const [sudoUnlocked, setSudoUnlocked] = useState(false);
  const [sudoExpiresAt, setSudoExpiresAt] = useState<string | null>(null);
  const [statusError, setStatusError] = useState("");
  const [loginNotice, setLoginNotice] = useState("");
  const [checkingStatus, setCheckingStatus] = useState(false);

  const authStateRef = useRef<AuthState>(authState);
  authStateRef.current = authState;
  const authEpochRef = useRef(0);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem("citrine-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (authState !== "authenticated") {
      document.title = "Citrine";
    }
  }, [authState]);

  const postChannel = useCallback((msg: AuthChannelMsg) => {
    try {
      channelRef.current?.postMessage(msg);
    } catch {
      return;
    }
  }, []);

  const handleLoggedOut = useCallback(
    (notice: string, broadcast: boolean) => {
      const wasAuthenticated = authStateRef.current === "authenticated";
      authEpochRef.current += 1;
      refreshInFlightRef.current = null;
      setAuthState("unauthenticated");
      setSudoUnlocked(false);
      setSudoExpiresAt(null);
      setLoginNotice(notice);
      if (broadcast && wasAuthenticated) {
        postChannel({ type: "logout" });
      }
    },
    [postChannel],
  );

  const handleAuthenticated = useCallback(
    (expiresAt: string | null, unlocked: boolean, broadcast: boolean) => {
      authEpochRef.current += 1;
      refreshInFlightRef.current = null;
      setAuthMode((prev) => (prev === "unknown" ? "asks" : prev));
      setSudoUnlocked(unlocked);
      setSudoExpiresAt(expiresAt);
      setStatusError("");
      setLoginNotice("");
      setAuthState("authenticated");
      if (broadcast) {
        postChannel({ type: "login" });
      }
    },
    [postChannel],
  );

  const refreshAuthStatus = useCallback(
    (silent = false): Promise<void> => {
      if (refreshInFlightRef.current) return refreshInFlightRef.current;
      const epoch = authEpochRef.current;
      if (!silent) setCheckingStatus(true);

      const p = (async () => {
        try {
          const res = await apiGet<AuthStatusDTO>("/api/sudo/status");
          if (epoch !== authEpochRef.current) return;

          const mode: SudoMode =
            res.mode === "asks" || res.mode === "free" || res.mode === "absent" || res.mode === "unknown"
              ? res.mode
              : "unknown";
          const isAuthed = res.authenticated === true && mode !== "absent" && mode !== "unknown";

          setAuthMode(mode);
          setStatusError("");

          if (isAuthed) {
            setSudoUnlocked(Boolean(res.unlocked));
            setSudoExpiresAt(res.expiresAt ?? null);
            setLoginNotice("");
            setAuthState("authenticated");
          } else {
            const wasAuthed = authStateRef.current === "authenticated";
            setSudoUnlocked(false);
            setSudoExpiresAt(null);
            setAuthState("unauthenticated");
            if (wasAuthed) {
              setLoginNotice("Session expired. Sign in again.");
              postChannel({ type: "logout" });
            }
          }
        } catch (e) {
          if (epoch !== authEpochRef.current) return;
          if (authStateRef.current !== "authenticated") {
            setAuthMode("unknown");
            setSudoUnlocked(false);
            setSudoExpiresAt(null);
            setStatusError(
              e instanceof Error ? e.message : "Could not reach server to check authentication status.",
            );
            setAuthState("unauthenticated");
          }
        } finally {
          if (epoch === authEpochRef.current) {
            if (!silent) setCheckingStatus(false);
            refreshInFlightRef.current = null;
          }
        }
      })();

      refreshInFlightRef.current = p;
      return p;
    },
    [postChannel],
  );

  useEffect(() => {
    setAuthLostHandler(() => {
      handleLoggedOut("Session expired. Sign in again.", true);
    });
    return () => setAuthLostHandler(null);
  }, [handleLoggedOut]);

  useEffect(() => {
    const ch = openAuthChannel();
    channelRef.current = ch;
    if (!ch) return;

    ch.onmessage = (ev: MessageEvent<AuthChannelMsg>) => {
      const type = ev.data?.type;
      if (type === "logout") {
        if (authStateRef.current === "authenticated") {
          handleLoggedOut("Signed out in another tab.", false);
        }
      } else if (type === "login" || type === "refresh") {
        void refreshAuthStatus(true);
      }
    };

    return () => {
      ch.close();
      if (channelRef.current === ch) channelRef.current = null;
    };
  }, [handleLoggedOut, refreshAuthStatus]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshAuthStatus(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [refreshAuthStatus]);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }, []);

  const syncFromState = useCallback((mode?: SudoMode, unlocked?: boolean, expiresAt?: string) => {
    if (mode) setAuthMode(mode);
    if (unlocked !== undefined) setSudoUnlocked(unlocked);
    if (expiresAt !== undefined) setSudoExpiresAt(expiresAt || null);
  }, []);

  if (authState === "loading") {
    return (
      <div className="login-shell">
        <button
          type="button"
          className="btn btn-icon login-theme-btn"
          onClick={toggleTheme}
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          aria-label="Toggle theme"
        >
          {theme === "dark" ? <IconSun /> : <IconMoon />}
        </button>
        <div className="login-card">
          <div className="login-brand">
            <CitrineMark size={32} />
            <span className="wordmark login-wordmark">Citrine</span>
          </div>
          <LoadingState label="Checking session…" />
        </div>
      </div>
    );
  }

  if (authState !== "authenticated") {
    return (
      <LoginView
        mode={authMode}
        statusError={statusError}
        notice={loginNotice}
        checking={checkingStatus}
        theme={theme}
        onToggleTheme={toggleTheme}
        onRetry={() => void refreshAuthStatus()}
        onAuthenticated={(exp, unlocked) => handleAuthenticated(exp, unlocked, true)}
      />
    );
  }

  return (
    <DashboardApp
      authMode={authMode}
      sudoUnlocked={sudoUnlocked}
      sudoExpiresAt={sudoExpiresAt}
      theme={theme}
      onToggleTheme={toggleTheme}
      onRefreshAuth={() => void refreshAuthStatus(true)}
      onLoggedOut={(notice) => handleLoggedOut(notice, true)}
      onSyncAuth={syncFromState}
    />
  );
}

function DashboardApp({
  authMode,
  sudoUnlocked,
  sudoExpiresAt,
  theme,
  onToggleTheme,
  onRefreshAuth,
  onLoggedOut,
  onSyncAuth,
}: {
  authMode: SudoMode;
  sudoUnlocked: boolean;
  sudoExpiresAt: string | null;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onRefreshAuth: () => void;
  onLoggedOut: (notice: string) => void;
  onSyncAuth: (mode?: SudoMode, unlocked?: boolean, expiresAt?: string) => void;
}) {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [windowId, setWindowId] = useState<WindowId>("24h");
  const [bots, setBots] = useState(false);

  const [state, setState] = useState<StateDTO | null>(null);
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [connected, setConnected] = useState(true);
  const [tailscaleUser, setTailscaleUser] = useState<TailscaleUser | null>(null);
  const [locking, setLocking] = useState(false);

  const [tasksOpen, setTasksOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [agyConfirmOpen, setAgyConfirmOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [terminals, setTerminals] = useState<TerminalSpec[]>([]);
  const [activeTermId, setActiveTermId] = useState<string | null>(null);
  const [termOpen, setTermOpen] = useState(false);

  const [pendingLogSource, setPendingLogSource] = useState<LogSourceDTO | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const toastIdRef = useRef(0);
  const termIdRef = useRef(0);
  const lastExpiryCheckRef = useRef(0);

  const shieldEnabled = state?.meta.shieldEnabled ?? true;
  const tabs = useMemo(
    () => (shieldEnabled ? ALL_TABS : ALL_TABS.filter((t) => t.id !== "allowed")),
    [shieldEnabled],
  );

  useEffect(() => {
    if (!shieldEnabled && tab === "allowed") {
      setTab("blocked");
    }
  }, [shieldEnabled, tab]);

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const site = state?.meta.site;
    document.title = site ? `Citrine · ${site}` : "Citrine";
  }, [state?.meta.site]);

  useEffect(() => {
    if (window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, "", `#${tab}`);
    }
  }, [tab]);

  useEffect(() => {
    const onHash = () => setTab(initialTab());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const notify = useCallback((level: Level, text: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, level, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await apiGet<StateDTO>(
          `/api/state?tab=${encodeURIComponent(tab)}&window=${encodeURIComponent(windowId)}&bots=${bots ? "1" : "0"}`,
        );
        if (!active) return;
        setState(res);
        setTasks(res.tasks ?? []);
        onSyncAuth(res.meta?.sudoMode, res.sudoUnlocked, res.sudoExpiresAt);
        if (res.tailscaleUser) setTailscaleUser(res.tailscaleUser);
      } catch {
        return;
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams({
      tab,
      window: windowId,
      bots: bots ? "1" : "0",
    });
    const es = new EventSource(`/api/events?${params.toString()}`);
    let lostTimer: ReturnType<typeof setTimeout> | null = null;
    let hadError = false;

    const markConnected = () => {
      if (lostTimer) {
        clearTimeout(lostTimer);
        lostTimer = null;
      }
      setConnected(true);
    };

    es.onopen = () => {
      markConnected();
      if (hadError) {
        hadError = false;
        onRefreshAuth();
      }
    };

    es.onerror = () => {
      hadError = true;
      onRefreshAuth();
      if (!lostTimer) {
        lostTimer = setTimeout(() => {
          setConnected(false);
        }, 1500);
      }
    };

    es.addEventListener("state", (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as StateDTO;
        markConnected();
        setState(next);
        if (next.tasks) {
          setTasks(next.tasks);
        }
      } catch {
        return;
      }
    });

    es.addEventListener("task_started", (ev) => {
      try {
        const tk = JSON.parse((ev as MessageEvent).data) as TaskDTO;
        setTasks((prev) => [...prev.filter((t) => t.id !== tk.id), tk]);
      } catch {
        return;
      }
    });

    es.addEventListener("task_line", (ev) => {
      try {
        const msg = JSON.parse((ev as MessageEvent).data) as { id: number; line: LogLine };
        setTasks((prev) =>
          prev.map((t) =>
            t.id === msg.id ? { ...t, lines: [...t.lines.slice(-3999), msg.line], last: msg.line.text } : t,
          ),
        );
      } catch {
        return;
      }
    });

    es.addEventListener("task_ended", (ev) => {
      try {
        const tk = JSON.parse((ev as MessageEvent).data) as TaskDTO;
        setTasks((prev) => prev.map((t) => (t.id === tk.id ? tk : t)));
        onRefreshAuth();
      } catch {
        return;
      }
    });

    es.addEventListener("toast", (ev) => {
      try {
        const msg = JSON.parse((ev as MessageEvent).data) as { level: Level; text: string };
        notify(msg.level, msg.text);
      } catch {
        return;
      }
    });

    return () => {
      if (lostTimer) clearTimeout(lostTimer);
      es.close();
    };
  }, [tab, windowId, bots, notify, onRefreshAuth]);

  useEffect(() => {
    if (!sudoUnlocked || !sudoExpiresAt) return;
    const expMs = new Date(sudoExpiresAt).getTime();
    if (nowTick >= expMs && nowTick - lastExpiryCheckRef.current >= 5000) {
      lastExpiryCheckRef.current = nowTick;
      onRefreshAuth();
    }
  }, [nowTick, sudoUnlocked, sudoExpiresAt, onRefreshAuth]);

  const runAction = useCallback(
    (fn: () => Promise<void>) => {
      void (async () => {
        try {
          await fn();
          onRefreshAuth();
        } catch (e) {
          if (e instanceof AuthRequiredError) {
            return;
          }
          notify("bad", e instanceof ApiError || e instanceof Error ? e.message : "Action failed");
        }
      })();
    },
    [notify, onRefreshAuth],
  );

  const handleSignOut = useCallback(() => {
    if (locking) return;
    setLocking(true);
    void apiPost("/api/sudo/lock")
      .then(() => {
        onLoggedOut("Signed out.");
      })
      .catch((e) => {
        if (e instanceof AuthRequiredError) {
          onLoggedOut("Signed out.");
          return;
        }
        notify("bad", e instanceof Error ? `Couldn't sign out: ${e.message}` : "Couldn't sign out");
        onRefreshAuth();
      })
      .finally(() => {
        setLocking(false);
      });
  }, [locking, notify, onLoggedOut, onRefreshAuth]);

  const openTerminal = useCallback(
    (kind: "host" | "container" | "agy", name?: string, install?: boolean) => {
      const id = `term-${++termIdRef.current}`;
      const title =
        kind === "agy" ? "Antigravity" : kind === "container" && name ? name : "Host shell";
      setTerminals((prev) => [
        ...prev,
        { id, kind, name, title, install: kind === "agy" && install ? true : undefined },
      ]);
      setActiveTermId(id);
      setTermOpen(true);
    },
    [],
  );

  const triggerAgy = useCallback(() => {
    if (state?.meta.agyInstalled) {
      openTerminal("agy");
    } else {
      setAgyConfirmOpen(true);
    }
  }, [state?.meta.agyInstalled, openTerminal]);

  const closeTerminalTab = useCallback((id: string) => {
    setTerminals((prev) => {
      const next = prev.filter((t) => t.id !== id);
      setActiveTermId((cur) => {
        if (cur !== id) return cur;
        return next.length > 0 ? next[next.length - 1].id : null;
      });
      if (next.length === 0) setTermOpen(false);
      return next;
    });
  }, []);

  const handleRefresh = useCallback(() => {
    notify("none", "Refreshing");
    void apiPost("/api/refresh", { tab, window: windowId, bots }).catch((e) => {
      if (e instanceof AuthRequiredError) return;
      if (e instanceof ApiError && e.status === 429) {
        notify("warn", e.message);
      }
    });
  }, [tab, windowId, bots, notify]);

  const handleOpenLogs = useCallback((src: LogSourceDTO) => {
    setPendingLogSource(src);
    setTab("logs");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest(".xterm"))
      ) {
        return;
      }
      if (agyConfirmOpen || helpOpen) return;

      if (e.key === "?") {
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key === "t") {
        e.preventDefault();
        setTasksOpen((o) => !o);
      } else if (e.key === "r") {
        e.preventDefault();
        handleRefresh();
      } else if (e.key === "`") {
        e.preventDefault();
        if (terminals.length === 0) {
          openTerminal("host");
        } else {
          setTermOpen((o) => !o);
        }
      } else if (/^[0-9]$/.test(e.key)) {
        const idx = e.key === "0" ? 9 : Number(e.key) - 1;
        if (idx >= 0 && idx < tabs.length) {
          e.preventDefault();
          setTab(tabs[idx].id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabs, handleRefresh, terminals.length, openTerminal, agyConfirmOpen, helpOpen]);

  const runningTasks = tasks.filter((t) => t.running);
  const meta = state?.meta;
  const effectiveMode = meta?.sudoMode ?? authMode;
  const canMutateSecrets = effectiveMode === "free" || sudoUnlocked;

  const sudoRemaining = useMemo(() => {
    if (!sudoUnlocked || !sudoExpiresAt) return "";
    const sec = Math.max(0, Math.round((new Date(sudoExpiresAt).getTime() - nowTick) / 1000));
    return sec > 0 ? spanSec(sec) : "";
  }, [sudoUnlocked, sudoExpiresAt, nowTick]);

  const clockStr = useMemo(() => {
    const d = new Date(nowTick);
    try {
      if (meta?.timezone) {
        return new Intl.DateTimeFormat("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
          timeZone: meta.timezone,
        }).format(d);
      }
    } catch {
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    }
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }, [nowTick, meta?.timezone]);

  return (
    <div className="shell" style={{ paddingBottom: termOpen ? 360 : 0 }}>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="header-row">
            <div className="brand-group">
              <button
                type="button"
                className="brand-btn"
                onClick={() => setTab("overview")}
                title="Overview"
              >
                <CitrineMark size={26} />
                <span className="wordmark">Citrine</span>
              </button>
              {meta?.site && <span className="site-label">{meta.site}</span>}
              {meta?.userMismatch && (
                <span className="badge warn">as {meta.userMismatch}</span>
              )}
              {meta?.version && (
                <span className="dim mono nowrap hide-mobile" style={{ fontSize: 12 }}>
                  {meta.version}
                </span>
              )}
              {meta && meta.uptimeSec > 0 && (
                <span className="dim mono nowrap hide-mobile" style={{ fontSize: 12 }}>
                  up {spanSec(meta.uptimeSec)}
                </span>
              )}
              <span className="muted mono nowrap" style={{ fontSize: 12 }}>
                {clockStr}
              </span>
            </div>

            <div className="header-actions">
              {tailscaleUser?.login && (
                <span className="meta-chip hide-mobile" title={tailscaleUser.name || tailscaleUser.login}>
                  <Dot level="ok" />
                  <span>{tailscaleUser.login}</span>
                </span>
              )}

              {runningTasks.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-sm btn-accent-soft"
                  onClick={() => setTasksOpen(true)}
                >
                  <Spinner />
                  <span>{runningTasks[runningTasks.length - 1].title}</span>
                  <span className="mono dim">
                    {elapsedMs(runningTasks[runningTasks.length - 1].tookMs)}
                  </span>
                  {runningTasks.length > 1 && <span>+{runningTasks.length - 1}</span>}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setTasksOpen(true)}
                  title="Tasks (t)"
                >
                  <IconList />
                  <span>Tasks</span>
                  {tasks.length > 0 && <span className="dim mono">{tasks.length}</span>}
                </button>
              )}

              <button
                type="button"
                className={`btn btn-sm${termOpen ? " btn-accent-soft" : ""}`}
                onClick={() => {
                  if (terminals.length === 0) openTerminal("host");
                  else setTermOpen((o) => !o);
                }}
                title="Host shell (`)"
              >
                <IconTerminal />
                <span>Shell</span>
                {terminals.length > 0 && <span className="dim mono">{terminals.length}</span>}
              </button>

              <button
                type="button"
                className="btn btn-sm"
                onClick={triggerAgy}
                title="Antigravity CLI"
              >
                <IconSparkles />
                <span>Antigravity</span>
              </button>

              {effectiveMode === "asks" && (
                <button
                  type="button"
                  className="btn btn-sm btn-ok-soft"
                  disabled={locking}
                  onClick={handleSignOut}
                  title="Lock session and sign out"
                >
                  <IconUnlock />
                  <span>
                    {locking ? "Signing out…" : `Sign out${sudoRemaining ? ` · ${sudoRemaining}` : ""}`}
                  </span>
                </button>
              )}

              <button
                type="button"
                className="btn btn-icon"
                onClick={handleRefresh}
                title="Refresh (r)"
                aria-label="Refresh"
              >
                <IconRefresh />
              </button>

              <button
                type="button"
                className="btn btn-icon"
                onClick={onToggleTheme}
                title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
                aria-label="Toggle theme"
              >
                {theme === "dark" ? <IconSun /> : <IconMoon />}
              </button>

              <button
                type="button"
                className="btn btn-icon"
                onClick={() => setHelpOpen(true)}
                title="Keyboard shortcuts (?)"
                aria-label="Keyboard shortcuts"
              >
                <IconHelp />
              </button>
            </div>
          </div>

          <nav className="tabbar" aria-label="Dashboard sections">
            {tabs.map((t, i) => (
              <button
                key={t.id}
                type="button"
                className={`tab-btn${tab === t.id ? " active" : ""}`}
                onClick={() => setTab(t.id)}
              >
                <span className="tab-num">{(i + 1) % 10}</span>
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
        </div>
      </header>

      {!connected && (
        <div className="banner" role="status">
          <Spinner />
          <span>Connection to {meta?.hostname || "server"} lost — reconnecting automatically…</span>
        </div>
      )}

      <main className="main">
        {tab === "overview" && (
          <OverviewTab
            data={state?.overview}
            shieldEnabled={shieldEnabled}
            onNavigate={setTab}
            onOpenLogs={handleOpenLogs}
          />
        )}
        {tab === "containers" && (
          <ContainersTab
            data={state?.containers}
            onRunAction={runAction}
            onNotify={notify}
            onOpenLogs={handleOpenLogs}
            onOpenContainerTerminal={(name) => openTerminal("container", name)}
          />
        )}
        {tab === "services" && (
          <ServicesTab
            data={state?.services}
            onRunAction={runAction}
            onOpenLogs={handleOpenLogs}
          />
        )}
        {tab === "storage" && <StorageTab data={state?.storage} onRunAction={runAction} />}
        {tab === "backups" && (
          <BackupsTab
            data={state?.backups}
            onRunAction={runAction}
            onOpenLogs={handleOpenLogs}
          />
        )}
        {tab === "system" && (
          <SystemTab
            data={state?.system}
            authenticated={canMutateSecrets}
            onRequireAuth={() => onLoggedOut("Session expired. Sign in again.")}
            onRunAction={runAction}
          />
        )}
        {tab === "network" && <NetworkTab data={state?.network} />}
        {tab === "allowed" && (
          <AllowedTab
            data={state?.allowed}
            windowId={windowId}
            bots={bots}
            onWindowChange={setWindowId}
            onBotsChange={setBots}
          />
        )}
        {tab === "blocked" && (
          <BlockedTab
            data={state?.blocked}
            windowId={windowId}
            onWindowChange={setWindowId}
          />
        )}
        {tab === "logs" && (
          <LogsTab
            initialSource={pendingLogSource}
            onClearInitial={() => setPendingLogSource(null)}
            onAuthCheck={onRefreshAuth}
          />
        )}
      </main>

      {tasksOpen && <TasksDrawer tasks={tasks} onClose={() => setTasksOpen(false)} />}

      {termOpen && terminals.length > 0 && (
        <Suspense fallback={null}>
          <TerminalDrawer
            sessions={terminals}
            activeId={activeTermId}
            open={termOpen}
            theme={theme}
            onSelect={setActiveTermId}
            onCloseTab={closeTerminalTab}
            onNewHost={() => openTerminal("host")}
            onNewAgy={triggerAgy}
            onHide={() => setTermOpen(false)}
            onAuthCheck={onRefreshAuth}
          />
        </Suspense>
      )}

      {agyConfirmOpen && (
        <ConfirmModal
          title="Install Antigravity CLI?"
          body={
            "Antigravity CLI is not yet installed on this server.\n\nConfirming will download and run the installer on-demand from https://antigravity.google/cli/install.sh into ~/.local/bin/agy without auto-approving agent commands."
          }
          confirmLabel="Install & open"
          onClose={() => setAgyConfirmOpen(false)}
          onConfirm={() => {
            setAgyConfirmOpen(false);
            openTerminal("agy", undefined, true);
          }}
        />
      )}

      {helpOpen && <HelpModal shieldEnabled={shieldEnabled} onClose={() => setHelpOpen(false)} />}

      {toasts.length > 0 && (
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.level === "ok" ? (
                <span className="lv-ok">✓</span>
              ) : t.level === "bad" ? (
                <span className="lv-bad">✗</span>
              ) : (
                <Dot level={t.level} />
              )}
              <span>{t.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

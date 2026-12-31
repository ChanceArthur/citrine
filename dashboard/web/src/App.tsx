import { ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, AuthRequiredError, SudoRequiredError, apiGet, apiPost, setAuthLostHandler } from "./api";
import { elapsedMs, initials, pct, spanSec } from "./format";
import {
  AuthStatusDTO,
  Level,
  LogLine,
  LogSourceDTO,
  NavSummaryContainerDTO,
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
  IconActivity,
  IconAlertTriangle,
  IconAnalytics,
  IconBox,
  IconCheckCircle,
  IconClose,
  IconCloudUpload,
  IconGlobe,
  IconHardDrive,
  IconHelp,
  IconKey,
  IconList,
  IconLock,
  IconMenu,
  IconMoon,
  IconOverview,
  IconRefresh,
  IconScrollText,
  IconSearch,
  IconServer,
  IconShield,
  IconSidebar,
  IconSparkles,
  IconSun,
  IconTerminal,
  IconUnlock,
} from "./components/Icons";
import { CommandPalette } from "./components/CommandPalette";
import { LoginView } from "./components/LoginView";
import { ConfirmModal, HelpModal, InstallAppModal, PasskeysModal, SecretsModal, SudoModal } from "./components/Modal";
import { TasksDrawer } from "./components/TasksDrawer";
const TerminalDrawer = lazy(() =>
  import("./components/TerminalDrawer").then((m) => ({ default: m.TerminalDrawer })),
);
import { Badge, Dot, LoadingState, Spinner } from "./components/Widgets";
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

interface NavItemDef {
  id: TabId;
  group: string;
  label: string;
  title: string;
  subtitle: string;
  icon: ReactNode;
}

const ALL_NAV_ITEMS: NavItemDef[] = [
  {
    id: "overview",
    group: "Monitor",
    label: "Overview",
    title: "System Overview",
    subtitle: "Real-time host telemetry, subsystem health, active alerts, and scheduled jobs",
    icon: <IconOverview size={17} />,
  },
  {
    id: "containers",
    group: "Workloads",
    label: "Containers",
    title: "Containers & Apps",
    subtitle: "Rootless Podman quadlets, resource consumption, image updates, and Citrine apps",
    icon: <IconBox size={17} />,
  },
  {
    id: "services",
    group: "Workloads",
    label: "Services & Timers",
    title: "Services & Scheduled Jobs",
    subtitle: "Systemd timers, host daemons, and user-level units",
    icon: <IconActivity size={17} />,
  },
  {
    id: "storage",
    group: "Infrastructure",
    label: "Storage & Disks",
    title: "Storage Pool & Physical Disks",
    subtitle: "Btrfs RAID1 pool capacity, checksum scrubbing, and drive SMART telemetry",
    icon: <IconHardDrive size={17} />,
  },
  {
    id: "backups",
    group: "Infrastructure",
    label: "Backups",
    title: "Backups & Recovery",
    subtitle: "Cloudflare R2 snapshots, automatic USB drive backups, and database restoration",
    icon: <IconCloudUpload size={17} />,
  },
  {
    id: "system",
    group: "Infrastructure",
    label: "Host & OS",
    title: "Host & Operating System",
    subtitle: "Signed Fedora CoreOS deployments, OS updates, secrets vault, and power management",
    icon: <IconServer size={17} />,
  },
  {
    id: "network",
    group: "Infrastructure",
    label: "Network & Tailnet",
    title: "Network & Tailnet Mesh",
    subtitle: "Tailscale node identity, Serve HTTPS routes, physical interfaces, and connected peers",
    icon: <IconGlobe size={17} />,
  },
  {
    id: "allowed",
    group: "Edge & Security",
    label: "Traffic & Visitors",
    title: "Edge Traffic & Visitors",
    subtitle: "Cloudflare request analytics, cache efficiency, origin latency, and live visitor log",
    icon: <IconAnalytics size={17} />,
  },
  {
    id: "blocked",
    group: "Edge & Security",
    label: "WAF & Threats",
    title: "WAF & Threat Mitigation",
    subtitle: "Stopped requests, Cloudflare firewall rule hits, and edge security events",
    icon: <IconShield size={17} />,
  },
  {
    id: "logs",
    group: "Observability",
    label: "Journal Logs",
    title: "Systemd Journal Explorer",
    subtitle: "Live streaming system and workload logs with severity and unit filtering",
    icon: <IconScrollText size={17} />,
  },
];

function initialTab(): TabId {
  const hash = window.location.hash.replace(/^#\/?/, "");
  const found = ALL_NAV_ITEMS.find((t) => t.id === hash);
  return found ? found.id : "overview";
}

function initialTheme(): "dark" | "light" {
  const saved = window.localStorage.getItem("citrine-theme");
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function initialSidebarCollapsed(): boolean {
  return window.localStorage.getItem("citrine-sidebar") === "collapsed";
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
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string | null>(null);
  const [passkeysAvailable, setPasskeysAvailable] = useState(false);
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
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", theme === "dark" ? "#0a0b0f" : "#f4f4f1");
    }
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
          setPasskeysAvailable(Boolean(res.passkeysAvailable));
          setStatusError("");

          if (isAuthed) {
            setSudoUnlocked(Boolean(res.unlocked));
            setSudoExpiresAt(res.expiresAt ?? null);
            setSessionExpiresAt(res.sessionExpiresAt ?? res.expiresAt ?? null);
            setLoginNotice("");
            setAuthState("authenticated");
          } else {
            const wasAuthed = authStateRef.current === "authenticated";
            setSudoUnlocked(false);
            setSudoExpiresAt(null);
            setSessionExpiresAt(null);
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
            setSessionExpiresAt(null);
            setPasskeysAvailable(false);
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

  const handleLoggedOut = useCallback(
    (notice: string, broadcast: boolean) => {
      const wasAuthenticated = authStateRef.current === "authenticated";
      authEpochRef.current += 1;
      refreshInFlightRef.current = null;
      authStateRef.current = "unauthenticated";
      setAuthState("unauthenticated");
      setSudoUnlocked(false);
      setSudoExpiresAt(null);
      setSessionExpiresAt(null);
      setLoginNotice(notice);
      if (broadcast && wasAuthenticated) {
        postChannel({ type: "logout" });
      }
      void refreshAuthStatus(true);
    },
    [postChannel, refreshAuthStatus],
  );

  const handleAuthenticated = useCallback(
    (expiresAt: string | null, unlocked: boolean, nextSessionExpiresAt: string | null, broadcast: boolean) => {
      authEpochRef.current += 1;
      refreshInFlightRef.current = null;
      setAuthMode((prev) => (prev === "unknown" ? "asks" : prev));
      setSudoUnlocked(unlocked);
      setSudoExpiresAt(expiresAt);
      setSessionExpiresAt(nextSessionExpiresAt ?? expiresAt);
      setStatusError("");
      setLoginNotice("");
      setAuthState("authenticated");
      if (broadcast) {
        postChannel({ type: "login" });
      }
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

  const syncFromState = useCallback(
    (mode?: SudoMode, unlocked?: boolean, expiresAt?: string | null, nextSessionExpiresAt?: string | null) => {
      if (mode) setAuthMode(mode);
      if (unlocked !== undefined) setSudoUnlocked(unlocked);
      if (expiresAt !== undefined) setSudoExpiresAt(expiresAt || null);
      if (nextSessionExpiresAt !== undefined) setSessionExpiresAt(nextSessionExpiresAt || null);
    },
    [],
  );

  if (authState === "loading") {
    return (
      <div className="login-shell">
        <div className="login-ambient" aria-hidden="true" />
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
          <div className="login-head">
            <div className="login-emblem">
              <CitrineMark size={74} />
            </div>
            <div className="login-title-wrap">
              <h1 className="login-title">Citrine Console</h1>
            </div>
          </div>
          <LoadingState label="Verifying session…" />
        </div>
      </div>
    );
  }

  if (authState !== "authenticated") {
    return (
      <LoginView
        mode={authMode}
        passkeysAvailable={passkeysAvailable}
        statusError={statusError}
        notice={loginNotice}
        checking={checkingStatus}
        theme={theme}
        onToggleTheme={toggleTheme}
        onRetry={() => void refreshAuthStatus()}
        onAuthenticated={(exp, unlocked, sessExp) => handleAuthenticated(exp, unlocked, sessExp, true)}
      />
    );
  }

  return (
    <DashboardApp
      authMode={authMode}
      sudoUnlocked={sudoUnlocked}
      sudoExpiresAt={sudoExpiresAt}
      sessionExpiresAt={sessionExpiresAt}
      theme={theme}
      onToggleTheme={toggleTheme}
      onRefreshAuth={() => void refreshAuthStatus(true)}
      onBroadcastRefresh={() => postChannel({ type: "refresh" })}
      onLoggedOut={(notice) => handleLoggedOut(notice, true)}
      onSyncAuth={syncFromState}
    />
  );
}

function DashboardApp({
  authMode,
  sudoUnlocked,
  sudoExpiresAt,
  sessionExpiresAt,
  theme,
  onToggleTheme,
  onRefreshAuth,
  onBroadcastRefresh,
  onLoggedOut,
  onSyncAuth,
}: {
  authMode: SudoMode;
  sudoUnlocked: boolean;
  sudoExpiresAt: string | null;
  sessionExpiresAt: string | null;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onRefreshAuth: () => void;
  onBroadcastRefresh: () => void;
  onLoggedOut: (notice: string) => void;
  onSyncAuth: (
    mode?: SudoMode,
    unlocked?: boolean,
    expiresAt?: string | null,
    sessionExpiresAt?: string | null,
  ) => void;
}) {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [windowId, setWindowId] = useState<WindowId>("24h");
  const [bots, setBots] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [state, setState] = useState<StateDTO | null>(null);
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [connected, setConnected] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tailscaleUser, setTailscaleUser] = useState<TailscaleUser | null>(null);
  const [locking, setLocking] = useState(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [passkeysOpen, setPasskeysOpen] = useState(false);
  const [passkeyCount, setPasskeyCount] = useState(0);
  const [sudoPrompt, setSudoPrompt] = useState<{ reason?: string; retry?: () => Promise<void> } | null>(null);
  const [installAppOpen, setInstallAppOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [agyConfirmOpen, setAgyConfirmOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [terminals, setTerminals] = useState<TerminalSpec[]>([]);
  const [activeTermId, setActiveTermId] = useState<string | null>(null);
  const [termOpen, setTermOpen] = useState(false);
  const [termOffset, setTermOffset] = useState(0);

  const [pendingLogSource, setPendingLogSource] = useState<LogSourceDTO | null>(null);
  const [focusContainer, setFocusContainer] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const toastIdRef = useRef(0);
  const termIdRef = useRef(0);
  const lastExpiryCheckRef = useRef(0);

  const shieldEnabled = state?.meta.shieldEnabled ?? true;
  const navItems = useMemo(
    () => (shieldEnabled ? ALL_NAV_ITEMS : ALL_NAV_ITEMS.filter((t) => t.id !== "allowed")),
    [shieldEnabled],
  );

  const activeNav = useMemo(
    () => navItems.find((n) => n.id === tab) ?? navItems[0],
    [navItems, tab],
  );

  const navigate = useCallback((nextTab: TabId) => {
    setTab(nextTab);
    setMobileNavOpen(false);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem("citrine-sidebar", next ? "collapsed" : "expanded");
      return next;
    });
  }, []);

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
    document.title = site ? `${activeNav.label} · ${site} — Citrine` : `${activeNav.label} — Citrine`;
  }, [state?.meta.site, activeNav.label]);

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
    }, 5500);
  }, []);

  const mergeIncomingState = useCallback((next: StateDTO) => {
    setState((prev) => {
      if (!prev) return next;
      return {
        ...prev,
        ...next,
        summary: next.summary ?? prev.summary,
        overview: next.overview ?? prev.overview,
        containers: next.containers ?? prev.containers,
        services: next.services ?? prev.services,
        storage: next.storage ?? prev.storage,
        backups: next.backups ?? prev.backups,
        system: next.system ?? prev.system,
        network: next.network ?? prev.network,
        allowed:
          prev.window === next.window && prev.bots === next.bots
            ? (next.allowed ?? prev.allowed)
            : next.allowed,
        blocked: prev.window === next.window ? (next.blocked ?? prev.blocked) : next.blocked,
      };
    });
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await apiGet<StateDTO>(
          `/api/state?tab=${encodeURIComponent(tab)}&window=${encodeURIComponent(windowId)}&bots=${bots ? "1" : "0"}`,
        );
        if (!active) return;
        mergeIncomingState(res);
        setTasks(res.tasks ?? []);
        onSyncAuth(res.meta?.sudoMode, res.sudoUnlocked, res.sudoExpiresAt ?? null, res.sessionExpiresAt ?? null);
        if (typeof res.passkeyCount === "number") setPasskeyCount(res.passkeyCount);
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
        mergeIncomingState(next);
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
            t.id === msg.id
              ? { ...t, lines: [...t.lines.slice(-3999), msg.line], last: msg.line.text }
              : t,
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
  }, [tab, windowId, bots, notify, onRefreshAuth, mergeIncomingState]);

  useEffect(() => {
    const sudoExpired = sudoUnlocked && sudoExpiresAt && nowTick >= new Date(sudoExpiresAt).getTime();
    const sessExpired = sessionExpiresAt && nowTick >= new Date(sessionExpiresAt).getTime();
    if ((sudoExpired || sessExpired) && nowTick - lastExpiryCheckRef.current >= 5000) {
      lastExpiryCheckRef.current = nowTick;
      onRefreshAuth();
    }
  }, [nowTick, sudoUnlocked, sudoExpiresAt, sessionExpiresAt, onRefreshAuth]);

  const runAction = useCallback(
    (fn: () => Promise<void>) => {
      void (async () => {
        try {
          await fn();
          onRefreshAuth();
        } catch (e) {
          if (e instanceof SudoRequiredError) {
            setSudoPrompt({
              reason: "This action runs as root via sudo. Enter the server account password to continue.",
              retry: fn,
            });
            return;
          }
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
      setMobileNavOpen(false);
    },
    [],
  );

  const triggerAgy = useCallback(() => {
    setMobileNavOpen(false);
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
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 650);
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
    setMobileNavOpen(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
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
      if (paletteOpen || agyConfirmOpen || helpOpen || secretsOpen || passkeysOpen || sudoPrompt || installAppOpen) return;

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
        if (idx >= 0 && idx < navItems.length) {
          e.preventDefault();
          navigate(navItems[idx].id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    navItems,
    navigate,
    handleRefresh,
    terminals.length,
    openTerminal,
    paletteOpen,
    agyConfirmOpen,
    helpOpen,
    secretsOpen,
    passkeysOpen,
    sudoPrompt,
    installAppOpen,
  ]);

  const runningTasks = useMemo(() => tasks.filter((t) => t.running), [tasks]);
  const meta = state?.meta;
  const summary = state?.summary;
  const effectiveMode = meta?.sudoMode ?? authMode;

  const sudoRemaining = useMemo(() => {
    if (!sudoUnlocked || !sudoExpiresAt) return "";
    const sec = Math.max(0, Math.round((new Date(sudoExpiresAt).getTime() - nowTick) / 1000));
    return sec > 0 ? spanSec(sec) : "";
  }, [sudoUnlocked, sudoExpiresAt, nowTick]);

  const sessionRemaining = useMemo(() => {
    if (!sessionExpiresAt) return "";
    const sec = Math.max(0, Math.round((new Date(sessionExpiresAt).getTime() - nowTick) / 1000));
    return sec > 0 ? spanSec(sec) : "";
  }, [sessionExpiresAt, nowTick]);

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

  const paletteContainers = useMemo<NavSummaryContainerDTO[]>(() => {
    if (state?.containers?.items?.length) {
      return state.containers.items.map((c) => ({
        name: c.name,
        unit: c.unit,
        running: c.running,
        level: c.level,
      }));
    }
    return summary?.containerList ?? [];
  }, [state?.containers?.items, summary?.containerList]);

  const renderNavBadge = (id: TabId) => {
    if (!summary) return null;
    switch (id) {
      case "containers": {
        if (!summary.containersReady) return null;
        if (summary.containersSick > 0) {
          return (
            <span className={`nav-pill ${summary.containersLevel}`}>
              {summary.containersRunning}/{summary.containersTotal}
            </span>
          );
        }
        if (summary.containersPending > 0) {
          return <span className="nav-pill info">{summary.containersPending} new</span>;
        }
        if (summary.containersTotal > 0) {
          return (
            <span className="nav-pill neutral">
              {summary.containersRunning}/{summary.containersTotal}
            </span>
          );
        }
        return null;
      }
      case "services": {
        if (summary.failedReady && summary.failedUnits > 0) {
          return <span className="nav-pill bad">{summary.failedUnits}</span>;
        }
        return null;
      }
      case "storage": {
        if (summary.scrubActive) {
          return <span className="nav-pill info">Scrub</span>;
        }
        if (summary.poolReady && (summary.poolLevel === "bad" || summary.poolLevel === "warn")) {
          return <Dot level={summary.poolLevel} />;
        }
        if (summary.poolReady && summary.poolMounted) {
          return <span className="nav-pill neutral">{pct(summary.poolFrac)}</span>;
        }
        return null;
      }
      case "backups": {
        if (summary.backupRunning) {
          return <span className="nav-pill info">Active</span>;
        }
        if (summary.backupLevel === "bad" || summary.backupLevel === "warn") {
          return <Dot level={summary.backupLevel} />;
        }
        return null;
      }
      case "system": {
        if (summary.osStaged) {
          return <span className="nav-pill info">Staged</span>;
        }
        if (summary.osUpdatePending) {
          return <span className="nav-pill info">Update</span>;
        }
        if (summary.osPinned) {
          return <span className="nav-pill warn">Pinned</span>;
        }
        return null;
      }
      case "network": {
        if (summary.tailnetReady && summary.tailnetLevel !== "ok" && summary.tailnetLevel !== "none") {
          return <Dot level={summary.tailnetLevel} />;
        }
        return null;
      }
      default:
        return null;
    }
  };

  const navGroups = useMemo(() => {
    const out: { group: string; items: NavItemDef[] }[] = [];
    for (const item of navItems) {
      const last = out[out.length - 1];
      if (last && last.group === item.group) {
        last.items.push(item);
      } else {
        out.push({ group: item.group, items: [item] });
      }
    }
    return out;
  }, [navItems]);

  const latestRunningTask = runningTasks.length > 0 ? runningTasks[runningTasks.length - 1] : null;
  const runningTaskElapsed = useMemo(() => {
    if (!latestRunningTask) return "";
    const startedMs = new Date(latestRunningTask.started).getTime();
    if (Number.isFinite(startedMs)) {
      return elapsedMs(Math.max(latestRunningTask.tookMs, nowTick - startedMs));
    }
    return elapsedMs(latestRunningTask.tookMs);
  }, [latestRunningTask, nowTick]);

  return (
    <div className={`app-layout${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      {mobileNavOpen && (
        <div className="sidebar-scrim" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
      )}

      <aside className={`sidebar${mobileNavOpen ? " mobile-open" : ""}`} aria-label="Primary navigation">
        <div className="sidebar-top">
          <button
            type="button"
            className="sidebar-brand"
            onClick={() => navigate("overview")}
            title={meta?.site || meta?.hostname || "Citrine Overview"}
          >
            <div className="sidebar-gem">
              <CitrineMark size={30} />
            </div>
            <div className="sidebar-brand-text">
              <div className="sidebar-site">{meta?.site || meta?.hostname || "Citrine"}</div>
              <div className="sidebar-sub">
                <Dot level={connected ? "ok" : "warn"} pulse={connected} />
                <span>{connected ? (meta?.version ? `OS ${meta.version}` : "Connected") : "Reconnecting"}</span>
              </div>
            </div>
          </button>

          <button
            type="button"
            className="btn btn-icon btn-ghost sidebar-collapse-btn hide-mobile-flex"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!sidebarCollapsed}
          >
            <IconSidebar size={15} />
          </button>

          <button
            type="button"
            className="btn btn-icon btn-ghost sidebar-mobile-close show-mobile-flex"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <IconClose size={16} />
          </button>
        </div>

        <div className="sidebar-search-wrap">
          <button
            type="button"
            className="sidebar-search-btn"
            onClick={() => {
              setMobileNavOpen(false);
              setPaletteOpen(true);
            }}
            title="Jump to page or run command (⌘K)"
          >
            <IconSearch size={14} />
            <span className="sidebar-search-label">Jump or run…</span>
            <kbd className="kbd sidebar-kbd">⌘K</kbd>
          </button>
        </div>

        <nav className="sidebar-nav">
          {navGroups.map((g) => (
            <div key={g.group} className="nav-section">
              <div className="nav-section-label">{g.group}</div>
              {g.items.map((item) => {
                const active = tab === item.id;
                const badge = renderNavBadge(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item${active ? " active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => navigate(item.id)}
                    title={sidebarCollapsed ? item.label : undefined}
                  >
                    <span className="nav-item-icon">{item.icon}</span>
                    <span className="nav-item-label">{item.label}</span>
                    {badge && <span className="nav-item-badge">{badge}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-tools">
            <button
              type="button"
              className={`sidebar-tool-btn${termOpen ? " active" : ""}`}
              onClick={() => {
                if (terminals.length === 0) openTerminal("host");
                else {
                  setTermOpen((o) => !o);
                  setMobileNavOpen(false);
                }
              }}
              title="Host terminal (`)"
            >
              <IconTerminal size={15} />
              <span className="sidebar-tool-label">Terminal</span>
              {terminals.length > 0 && <span className="nav-pill accent">{terminals.length}</span>}
            </button>

            <button
              type="button"
              className="sidebar-tool-btn"
              onClick={triggerAgy}
              title="Launch Antigravity CLI"
            >
              <IconSparkles size={15} />
              <span className="sidebar-tool-label">Antigravity</span>
            </button>

            <button
              type="button"
              className={`sidebar-tool-btn${runningTasks.length > 0 ? " active" : ""}`}
              onClick={() => {
                setMobileNavOpen(false);
                setTasksOpen(true);
              }}
              title="Operations & tasks (T)"
            >
              {runningTasks.length > 0 ? <Spinner size={14} /> : <IconList size={15} />}
              <span className="sidebar-tool-label">Activity</span>
              {tasks.length > 0 && (
                <span className={`nav-pill ${runningTasks.length > 0 ? "info" : "neutral"}`}>
                  {runningTasks.length > 0 ? `${runningTasks.length} live` : tasks.length}
                </span>
              )}
            </button>

            <button
              type="button"
              className="sidebar-tool-btn show-mobile-flex"
              onClick={() => {
                setMobileNavOpen(false);
                setSecretsOpen(true);
              }}
              title="Open Secrets Vault"
            >
              <IconKey size={15} />
              <span className="sidebar-tool-label">Secrets</span>
            </button>
          </div>

          <div className="sidebar-account">
            <div className="account-identity" title={tailscaleUser?.login || meta?.hostname || "Authenticated"}>
              <div className="account-avatar">
                {initials(tailscaleUser?.name, tailscaleUser?.login || meta?.hostname)}
              </div>
              <div className="account-meta">
                <div className="account-name">
                  {tailscaleUser?.name || tailscaleUser?.login || meta?.hostname || "Admin"}
                </div>
                <div className="account-sub num">
                  {effectiveMode === "asks" && sudoRemaining
                    ? `Unlocked · ${sudoRemaining}`
                    : effectiveMode === "asks" && sessionRemaining
                      ? `Passkey · ${sessionRemaining}`
                      : meta?.uptimeSec
                        ? `Up ${spanSec(meta.uptimeSec)}`
                        : clockStr}
                </div>
              </div>
            </div>

            <div className="account-controls">
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={onToggleTheme}
                title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
                aria-label="Toggle theme"
              >
                {theme === "dark" ? <IconSun size={15} /> : <IconMoon size={15} />}
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setHelpOpen(true)}
                title="Keyboard shortcuts (?)"
                aria-label="Keyboard shortcuts"
              >
                <IconHelp size={15} />
              </button>
              {effectiveMode === "asks" && !sudoUnlocked && (
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  onClick={() =>
                    setSudoPrompt({
                      reason:
                        "Actions that modify the host execute as root. Enter your server password to unlock sudo for 15 minutes.",
                    })
                  }
                  title="Unlock sudo for root actions"
                  aria-label="Unlock sudo for root actions"
                >
                  <IconUnlock size={15} />
                </button>
              )}
              {effectiveMode === "asks" && (
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  disabled={locking}
                  onClick={handleSignOut}
                  title="Lock session & sign out"
                  aria-label="Lock session & sign out"
                >
                  <IconLock size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
      </aside>

      <div className="workspace-col" style={{ paddingBottom: termOffset > 0 ? termOffset + 12 : 0 }}>
        <header className="workspace-header">
          <div className="workspace-header-left">
            <button
              type="button"
              className="btn btn-icon btn-ghost mobile-menu-btn"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileNavOpen}
            >
              <IconMenu size={18} />
            </button>

            <div className="page-heading">
              <div className="page-eyebrow">
                <span>{activeNav.group}</span>
                {meta?.hostname && (
                  <>
                    <span className="eyebrow-sep">/</span>
                    <span className="mono">{meta.hostname}</span>
                  </>
                )}
                {meta?.userMismatch && (
                  <Badge level="warn">Running as {meta.userMismatch}</Badge>
                )}
              </div>
              <h1 className="page-title">{activeNav.title}</h1>
            </div>
          </div>

          <div className="workspace-header-right">
            {latestRunningTask && (
              <button
                type="button"
                className="live-task-pill"
                onClick={() => setTasksOpen(true)}
                title="View live operation output"
              >
                <Spinner size={13} />
                <span className="live-task-title">{latestRunningTask.title}</span>
                <span className="live-task-time num">{runningTaskElapsed}</span>
                {runningTasks.length > 1 && <Badge level="info">+{runningTasks.length - 1}</Badge>}
              </button>
            )}

            {!termOpen && terminals.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-accent-soft"
                onClick={() => setTermOpen(true)}
                title="Restore open terminal sessions (`)"
              >
                <IconTerminal size={14} />
                <span>
                  {terminals.length} {terminals.length === 1 ? "Shell" : "Shells"}
                </span>
              </button>
            )}

            <div className="header-host-facts hide-mobile">
              {meta && meta.uptimeSec > 0 && (
                <span className="host-fact num" title={`Kernel ${meta.kernel || "—"}`}>
                  Up {spanSec(meta.uptimeSec)}
                </span>
              )}
              <span className="host-fact num" title={meta?.timezone || "Server local time"}>
                {clockStr}
              </span>
            </div>

            <button
              type="button"
              className="btn btn-sm hide-mobile-flex"
              onClick={() => setSecretsOpen(true)}
              title="Open Secrets Vault"
            >
              <IconKey size={14} />
              <span>Secrets</span>
            </button>

            <button
              type="button"
              className="btn btn-icon"
              onClick={handleRefresh}
              title="Refresh data (R)"
              aria-label="Refresh"
            >
              <IconRefresh size={15} className={refreshing ? "spin-once" : ""} />
            </button>
          </div>
        </header>

        {!connected && (
          <div className="banner" role="status">
            <Spinner size={14} />
            <span>
              Connection to <strong>{meta?.hostname || "server"}</strong> interrupted — reconnecting automatically…
            </span>
          </div>
        )}

        <main className="workspace-main">
          {tab === "overview" && (
            <OverviewTab
              data={state?.overview}
              meta={meta}
              shieldEnabled={shieldEnabled}
              onNavigate={navigate}
              onOpenLogs={handleOpenLogs}
            />
          )}
          {tab === "containers" && (
            <ContainersTab
              data={state?.containers}
              focusContainer={focusContainer}
              onClearFocus={() => setFocusContainer(null)}
              onRunAction={runAction}
              onNotify={notify}
              onOpenLogs={handleOpenLogs}
              onOpenContainerTerminal={(name) => openTerminal("container", name)}
              onOpenInstallApp={() => setInstallAppOpen(true)}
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
              canManagePasskeys={effectiveMode === "asks"}
              passkeyCount={passkeyCount}
              onOpenSecrets={() => setSecretsOpen(true)}
              onOpenPasskeys={() => setPasskeysOpen(true)}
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
      </div>

      <CommandPalette
        open={paletteOpen}
        shieldEnabled={shieldEnabled}
        theme={theme}
        canSignOut={effectiveMode === "asks"}
        canManagePasskeys={effectiveMode === "asks"}
        canUnlockSudo={effectiveMode === "asks" && !sudoUnlocked}
        containers={paletteContainers}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onInspectContainer={(name) => {
          setFocusContainer(name);
          navigate("containers");
        }}
        onOpenContainerLogs={(name, unit) =>
          handleOpenLogs({ label: name, unit, user: true })
        }
        onOpenContainerShell={(name) => openTerminal("container", name)}
        onOpenHostShell={() => {
          if (terminals.length === 0) openTerminal("host");
          else setTermOpen(true);
        }}
        onOpenAgy={triggerAgy}
        onOpenTasks={() => setTasksOpen(true)}
        onOpenSecrets={() => setSecretsOpen(true)}
        onOpenPasskeys={() => setPasskeysOpen(true)}
        onUnlockSudo={() =>
          setSudoPrompt({
            reason:
              "Actions that modify the host execute as root. Enter your server password to unlock sudo for 15 minutes.",
          })
        }
        onOpenInstallApp={() => setInstallAppOpen(true)}
        onRefresh={handleRefresh}
        onToggleTheme={onToggleTheme}
        onOpenHelp={() => setHelpOpen(true)}
        onSignOut={handleSignOut}
      />

      {tasksOpen && (
        <TasksDrawer tasks={tasks} nowTick={nowTick} onClose={() => setTasksOpen(false)} />
      )}

      {terminals.length > 0 && (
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
            onHeightChange={setTermOffset}
          />
        </Suspense>
      )}

      {secretsOpen && (
        <SecretsModal
          authenticated
          onRequireAuth={() => onLoggedOut("Session expired. Sign in again.")}
          onRunAction={runAction}
          onClose={() => setSecretsOpen(false)}
        />
      )}

      {passkeysOpen && (
        <PasskeysModal
          sudoUnlocked={effectiveMode === "free" || sudoUnlocked}
          onRunAction={runAction}
          onCountChange={setPasskeyCount}
          onNotify={notify}
          onClose={() => setPasskeysOpen(false)}
        />
      )}

      {installAppOpen && (
        <InstallAppModal onRunAction={runAction} onClose={() => setInstallAppOpen(false)} />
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

      {sudoPrompt && (
        <SudoModal
          reason={sudoPrompt.reason}
          onClose={() => setSudoPrompt(null)}
          onUnlocked={(expiresAt, nextSessExp) => {
            const retry = sudoPrompt.retry;
            setSudoPrompt(null);
            onSyncAuth("asks", true, expiresAt ?? null, nextSessExp ?? null);
            onBroadcastRefresh();
            if (retry) {
              runAction(retry);
            } else {
              notify("ok", "Sudo unlocked for 15 minutes");
            }
          }}
        />
      )}

      {toasts.length > 0 && (
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.level}`}>
              {t.level === "ok" ? (
                <IconCheckCircle size={16} className="lv-ok" />
              ) : t.level === "bad" ? (
                <IconAlertTriangle size={16} className="lv-bad" />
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

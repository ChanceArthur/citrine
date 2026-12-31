import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { NavSummaryContainerDTO, TabId } from "../types";
import {
  IconActivity,
  IconAnalytics,
  IconBox,
  IconCloudUpload,
  IconGlobe,
  IconHardDrive,
  IconHelp,
  IconKey,
  IconList,
  IconLock,
  IconMoon,
  IconOverview,
  IconPasskey,
  IconPlus,
  IconRefresh,
  IconScrollText,
  IconSearch,
  IconServer,
  IconShield,
  IconSparkles,
  IconSun,
  IconTerminal,
  IconUnlock,
} from "./Icons";

export interface PaletteCommand {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  keywords?: string;
  icon: ReactNode;
  shortcut?: string;
  run: () => void;
}

export function CommandPalette({
  open,
  shieldEnabled,
  theme,
  canSignOut,
  canManagePasskeys,
  canUnlockSudo,
  containers,
  onClose,
  onNavigate,
  onInspectContainer,
  onOpenContainerLogs,
  onOpenContainerShell,
  onOpenHostShell,
  onOpenAgy,
  onOpenTasks,
  onOpenSecrets,
  onOpenPasskeys,
  onUnlockSudo,
  onOpenInstallApp,
  onRefresh,
  onToggleTheme,
  onOpenHelp,
  onSignOut,
}: {
  open: boolean;
  shieldEnabled: boolean;
  theme: "dark" | "light";
  canSignOut: boolean;
  canManagePasskeys: boolean;
  canUnlockSudo: boolean;
  containers: NavSummaryContainerDTO[];
  onClose: () => void;
  onNavigate: (tab: TabId) => void;
  onInspectContainer: (name: string) => void;
  onOpenContainerLogs: (name: string, unit: string) => void;
  onOpenContainerShell: (name: string) => void;
  onOpenHostShell: () => void;
  onOpenAgy: () => void;
  onOpenTasks: () => void;
  onOpenSecrets: () => void;
  onOpenPasskeys: () => void;
  onUnlockSudo: () => void;
  onOpenInstallApp: () => void;
  onRefresh: () => void;
  onToggleTheme: () => void;
  onOpenHelp: () => void;
  onSignOut: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const nav: PaletteCommand[] = [
      {
        id: "nav-overview",
        group: "Navigation",
        label: "Overview",
        subtitle: "System telemetry, subsystem health, alerts & upcoming timers",
        keywords: "home dashboard cpu memory health machine",
        icon: <IconOverview size={16} />,
        run: () => onNavigate("overview"),
      },
      {
        id: "nav-containers",
        group: "Navigation",
        label: "Containers",
        subtitle: "Podman quadlets, resource usage, image updates & Citrine apps",
        keywords: "docker podman quadlets apps workloads deploy",
        icon: <IconBox size={16} />,
        run: () => onNavigate("containers"),
      },
      {
        id: "nav-services",
        group: "Navigation",
        label: "Services & Timers",
        subtitle: "Scheduled jobs, system daemons & user systemd units",
        keywords: "systemd units timers cron scheduled failed daemons",
        icon: <IconActivity size={16} />,
        run: () => onNavigate("services"),
      },
      {
        id: "nav-storage",
        group: "Navigation",
        label: "Storage & Disks",
        subtitle: "Btrfs RAID1 pool capacity, data scrub & SMART drive health",
        keywords: "btrfs pool disks drives smart raid scrub nvme usb",
        icon: <IconHardDrive size={16} />,
        run: () => onNavigate("storage"),
      },
      {
        id: "nav-backups",
        group: "Navigation",
        label: "Backups",
        subtitle: "Cloudflare R2 snapshots, physical backup drive & database restore",
        keywords: "r2 restic snapshots restore database usb backup",
        icon: <IconCloudUpload size={16} />,
        run: () => onNavigate("backups"),
      },
      {
        id: "nav-system",
        group: "Navigation",
        label: "Host & OS",
        subtitle: "Fedora CoreOS deployments, OS updates, secrets & power controls",
        keywords: "ostree rpm-ostree coreos version rebase rollback reboot poweroff secrets",
        icon: <IconServer size={16} />,
        run: () => onNavigate("system"),
      },
      {
        id: "nav-network",
        group: "Navigation",
        label: "Network & Tailnet",
        subtitle: "Tailscale identity, Serve routes, NIC throughput & mesh peers",
        keywords: "tailscale tailnet peers interfaces ip dns routes serve",
        icon: <IconGlobe size={16} />,
        run: () => onNavigate("network"),
      },
    ];

    if (shieldEnabled) {
      nav.push({
        id: "nav-allowed",
        group: "Navigation",
        label: "Traffic & Visitors",
        subtitle: "Cloudflare edge analytics, cache hit rate, latency & visitor log",
        keywords: "allowed traffic visitors analytics cloudflare cache requests",
        icon: <IconAnalytics size={16} />,
        run: () => onNavigate("allowed"),
      });
    }

    nav.push(
      {
        id: "nav-blocked",
        group: "Navigation",
        label: "WAF & Threats",
        subtitle: "Blocked requests, Cloudflare firewall rules & security events",
        keywords: "blocked waf firewall shield threats bots stopped security",
        icon: <IconShield size={16} />,
        run: () => onNavigate("blocked"),
      },
      {
        id: "nav-logs",
        group: "Navigation",
        label: "Journal Logs",
        subtitle: "Live systemd journal streaming, unit filter & severity search",
        keywords: "journalctl logs stream errors warnings stdout",
        icon: <IconScrollText size={16} />,
        run: () => onNavigate("logs"),
      },
    );

    const actions: PaletteCommand[] = [
      {
        id: "act-shell",
        group: "Tools & Actions",
        label: "Open Host Shell",
        subtitle: "Launch an interactive terminal session on the server",
        keywords: "terminal bash ssh pty console",
        icon: <IconTerminal size={16} />,
        shortcut: "`",
        run: onOpenHostShell,
      },
      {
        id: "act-agy",
        group: "Tools & Actions",
        label: "Launch Antigravity CLI",
        subtitle: "Open Antigravity agent session in the terminal dock",
        keywords: "agy ai assistant agent terminal",
        icon: <IconSparkles size={16} />,
        run: onOpenAgy,
      },
      {
        id: "act-secrets",
        group: "Tools & Actions",
        label: "Manage Secrets Vault",
        subtitle: "Configure or rotate environment secrets in /etc/citrine/secrets.env",
        keywords: "env tokens keys credentials passwords secrets",
        icon: <IconKey size={16} />,
        run: onOpenSecrets,
      },
      {
        id: "act-install-app",
        group: "Tools & Actions",
        label: "Install Citrine App",
        subtitle: "Preview and install a containerized Citrine application",
        keywords: "add deploy container image quadlet app",
        icon: <IconPlus size={16} />,
        run: onOpenInstallApp,
      },
      {
        id: "act-tasks",
        group: "Tools & Actions",
        label: "View Activity & Tasks",
        subtitle: "Inspect running and completed background operations",
        keywords: "jobs background operations history output",
        icon: <IconList size={16} />,
        shortcut: "T",
        run: onOpenTasks,
      },
      {
        id: "act-refresh",
        group: "Tools & Actions",
        label: "Refresh Live Telemetry",
        subtitle: "Trigger an immediate probe refresh for the active section",
        keywords: "reload poll sync update",
        icon: <IconRefresh size={16} />,
        shortcut: "R",
        run: onRefresh,
      },
      {
        id: "act-theme",
        group: "Preferences",
        label: theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
        subtitle: "Toggle interface appearance",
        keywords: "appearance dark light mode color",
        icon: theme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />,
        run: onToggleTheme,
      },
      {
        id: "act-help",
        group: "Preferences",
        label: "Keyboard Shortcuts",
        subtitle: "View available hotkeys and navigation shortcuts",
        keywords: "hotkeys bindings help keys",
        icon: <IconHelp size={16} />,
        shortcut: "?",
        run: onOpenHelp,
      },
    ];

    if (canManagePasskeys) {
      actions.push({
        id: "act-passkeys",
        group: "Tools & Actions",
        label: "Manage Passkeys",
        subtitle: "Add or remove biometric and hardware passkeys for dashboard sign-in",
        keywords: "passkey webauthn touch id face id biometric fido security key",
        icon: <IconPasskey size={16} />,
        run: onOpenPasskeys,
      });
    }

    if (canUnlockSudo) {
      actions.push({
        id: "act-unlock-sudo",
        group: "Session",
        label: "Unlock Sudo",
        subtitle: "Enter the server account password to enable privileged root actions",
        keywords: "sudo root password elevate unlock admin",
        icon: <IconUnlock size={16} />,
        run: onUnlockSudo,
      });
    }

    if (canSignOut) {
      actions.push({
        id: "act-signout",
        group: "Session",
        label: "Lock & Sign Out",
        subtitle: "Clear cached sudo credentials and end this web session",
        keywords: "logout lock exit password",
        icon: <IconLock size={16} />,
        run: onSignOut,
      });
    }

    const workloadCmds: PaletteCommand[] = [];
    for (const c of containers) {
      workloadCmds.push({
        id: `ctr-inspect-${c.name}`,
        group: "Containers",
        label: `Inspect ${c.name}`,
        subtitle: c.running ? "Running container · Open details" : "Container · Open details",
        keywords: `${c.name} ${c.unit} container inspect`,
        icon: <IconBox size={16} />,
        run: () => onInspectContainer(c.name),
      });
      workloadCmds.push({
        id: `ctr-logs-${c.name}`,
        group: "Containers",
        label: `Logs: ${c.name}`,
        subtitle: `Stream journal logs for ${c.unit}`,
        keywords: `${c.name} ${c.unit} logs journal`,
        icon: <IconScrollText size={16} />,
        run: () => onOpenContainerLogs(c.name, c.unit),
      });
      if (c.running) {
        workloadCmds.push({
          id: `ctr-shell-${c.name}`,
          group: "Containers",
          label: `Shell: ${c.name}`,
          subtitle: `Open interactive shell inside ${c.name}`,
          keywords: `${c.name} exec terminal shell container`,
          icon: <IconTerminal size={16} />,
          run: () => onOpenContainerShell(c.name),
        });
      }
    }

    return [...nav, ...actions, ...workloadCmds];
  }, [
    shieldEnabled,
    theme,
    canSignOut,
    canManagePasskeys,
    canUnlockSudo,
    containers,
    onNavigate,
    onInspectContainer,
    onOpenContainerLogs,
    onOpenContainerShell,
    onOpenHostShell,
    onOpenAgy,
    onOpenTasks,
    onOpenSecrets,
    onOpenPasskeys,
    onUnlockSudo,
    onOpenInstallApp,
    onRefresh,
    onToggleTheme,
    onOpenHelp,
    onSignOut,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return commands.filter((c) => c.group !== "Containers" || c.id.startsWith("ctr-inspect-"));
    }
    const terms = q.split(/\s+/);
    return commands.filter((c) => {
      const hay = `${c.label} ${c.subtitle ?? ""} ${c.keywords ?? ""} ${c.group}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [commands, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector(`[data-palette-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, open]);

  if (!open) return null;

  const grouped: { group: string; items: { cmd: PaletteCommand; idx: number }[] }[] = [];
  filtered.forEach((cmd, idx) => {
    const last = grouped[grouped.length - 1];
    if (last && last.group === cmd.group) {
      last.items.push({ cmd, idx });
    } else {
      grouped.push({ group: cmd.group, items: [{ cmd, idx }] });
    }
  });

  const execute = (cmd?: PaletteCommand) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIdx((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIdx((i) => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            execute(filtered[activeIdx]);
          }
        }}
      >
        <div className="palette-search">
          <IconSearch size={17} className="palette-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="palette-input"
            placeholder="Jump to a section, inspect a container, or run an action…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
          <kbd className="kbd">Esc</kbd>
        </div>

        <div className="palette-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="palette-empty">No matching pages, containers, or actions</div>
          ) : (
            grouped.map((g) => (
              <div key={g.group} className="palette-group">
                <div className="palette-group-title">{g.group}</div>
                {g.items.map(({ cmd, idx }) => (
                  <button
                    key={cmd.id}
                    type="button"
                    data-palette-idx={idx}
                    className={`palette-item${idx === activeIdx ? " active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => execute(cmd)}
                  >
                    <span className="palette-item-icon">{cmd.icon}</span>
                    <span className="palette-item-text">
                      <span className="palette-item-label">{cmd.label}</span>
                      {cmd.subtitle && <span className="palette-item-sub">{cmd.subtitle}</span>}
                    </span>
                    {cmd.shortcut && <kbd className="kbd">{cmd.shortcut}</kbd>}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="palette-foot">
          <span>
            <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> Navigate
          </span>
          <span>
            <kbd className="kbd">↵</kbd> Select
          </span>
          <span>
            <kbd className="kbd">Esc</kbd> Dismiss
          </span>
        </div>
      </div>
    </div>
  );
}

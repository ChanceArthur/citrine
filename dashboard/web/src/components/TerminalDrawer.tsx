import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { TerminalSpec } from "../types";
import {
  IconBox,
  IconChevronDown,
  IconClose,
  IconMaximize,
  IconMinimize,
  IconPlus,
  IconSparkles,
  IconTerminal,
} from "./Icons";

const DARK_TERM_THEME = {
  background: "#0a0b0e",
  foreground: "#f3f4f6",
  cursor: "#f5b83d",
  cursorAccent: "#0a0b0e",
  selectionBackground: "rgba(245, 184, 61, 0.25)",
  black: "#16181f",
  red: "#f87171",
  green: "#34d399",
  yellow: "#f5b83d",
  blue: "#38bdf8",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e5e7eb",
  brightBlack: "#6b7280",
  brightRed: "#fca5a5",
  brightGreen: "#6ee7b7",
  brightYellow: "#fde047",
  brightBlue: "#7dd3fc",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

const LIGHT_TERM_THEME = {
  background: "#fcfbf8",
  foreground: "#18181b",
  cursor: "#b85d08",
  cursorAccent: "#fcfbf8",
  selectionBackground: "rgba(184, 93, 8, 0.2)",
  black: "#18181b",
  red: "#dc2626",
  green: "#15803d",
  yellow: "#b45309",
  blue: "#0369a1",
  magenta: "#7e22ce",
  cyan: "#0e7490",
  white: "#e4e4e7",
  brightBlack: "#71717a",
  brightRed: "#ef4444",
  brightGreen: "#16a34a",
  brightYellow: "#d97706",
  brightBlue: "#0284c7",
  brightMagenta: "#9333ea",
  brightCyan: "#0891b2",
  brightWhite: "#ffffff",
};

function openSafeTerminalLink(event: MouseEvent, uri: string, confirmTarget: boolean) {
  if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  if (confirmTarget && !window.confirm(`Open external link?\n\n${parsed.href}`)) return;
  window.open(parsed.href, "_blank", "noopener,noreferrer");
}

function TerminalInstance({
  spec,
  active,
  theme,
  heightTick,
  onAuthCheck,
}: {
  spec: TerminalSpec;
  active: boolean;
  theme: "dark" | "light";
  heightTick: number;
  onAuthCheck: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const onAuthCheckRef = useRef(onAuthCheck);
  onAuthCheckRef.current = onAuthCheck;
  const [status, setStatus] = useState<{ closed: boolean; message: string }>({
    closed: false,
    message: "",
  });
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.28,
      fontFamily: 'ui-monospace, "SFMono-Regular", "JetBrains Mono", Menlo, Monaco, Consolas, monospace',
      theme: theme === "dark" ? DARK_TERM_THEME : LIGHT_TERM_THEME,
      scrollback: 5000,
      linkHandler: {
        allowNonHttpProtocols: false,
        activate(event, text) {
          openSafeTerminalLink(event, text, true);
        },
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        openSafeTerminalLink(event, uri, false);
      }),
    );
    term.open(el);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({
      kind: spec.kind,
      cols: String(term.cols || 120),
      rows: String(term.rows || 32),
    });
    if (spec.name) params.set("name", spec.name);
    if (spec.kind === "agy" && spec.install) params.set("install", "1");

    const ws = new WebSocket(`${proto}//${window.location.host}/api/terminal/ws?${params.toString()}`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    const enc = new TextEncoder();
    let closedByServer = false;
    let disposed = false;

    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
        return;
      }
      if (typeof ev.data === "string") {
        try {
          const msg = JSON.parse(ev.data) as { type: string; code?: number; message?: string };
          if (msg.type === "exit") {
            closedByServer = true;
            setStatus({
              closed: true,
              message: msg.message || (msg.code ? `Exited with code ${msg.code}` : "Session ended"),
            });
          } else if (msg.type === "error") {
            closedByServer = true;
            setStatus({ closed: true, message: msg.message || "Terminal error" });
          }
        } catch {
          return;
        }
      }
    };

    ws.onclose = () => {
      if (!closedByServer && !disposed) {
        setStatus({ closed: true, message: "Connection closed" });
        onAuthCheckRef.current();
      }
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(enc.encode(data));
      }
    });

    const resizeSub = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    });

    const ro = new ResizeObserver(() => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) {
        try {
          fit.fit();
        } catch {
          return;
        }
      }
    });
    ro.observe(el);

    return () => {
      disposed = true;
      ro.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [spec.kind, spec.name, spec.install, epoch]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === "dark" ? DARK_TERM_THEME : LIGHT_TERM_THEME;
    }
  }, [theme]);

  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => {
      try {
        fitRef.current?.fit();
        termRef.current?.focus();
      } catch {
        return;
      }
    }, 30);
    return () => clearTimeout(t);
  }, [active, heightTick]);

  return (
    <div className={`term-pane${active ? " active" : ""}`}>
      <div className="term-canvas" ref={hostRef} />
      {status.closed && (
        <div className="term-exit-bar">
          <span>{status.message}</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => {
              setStatus({ closed: false, message: "" });
              setEpoch((n) => n + 1);
            }}
          >
            Reconnect session
          </button>
        </div>
      )}
    </div>
  );
}

export function TerminalDrawer({
  sessions,
  activeId,
  open,
  theme,
  onSelect,
  onCloseTab,
  onNewHost,
  onNewAgy,
  onHide,
  onAuthCheck,
  onHeightChange,
}: {
  sessions: TerminalSpec[];
  activeId: string | null;
  open: boolean;
  theme: "dark" | "light";
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewHost: () => void;
  onNewAgy: () => void;
  onHide: () => void;
  onAuthCheck: () => void;
  onHeightChange?: (px: number) => void;
}) {
  const [height, setHeight] = useState(340);
  const [fullscreen, setFullscreen] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open || sessions.length === 0) {
      onHeightChange?.(0);
    } else if (fullscreen) {
      onHeightChange?.(0);
    } else {
      onHeightChange?.(height);
    }
  }, [open, sessions.length, height, fullscreen, onHeightChange]);

  if (sessions.length === 0) return null;

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(200, Math.min(window.innerHeight - 100, startH + (startY - ev.clientY)));
      setHeight(next);
      setTick((t) => t + 1);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <section
      className={`term-dock${fullscreen ? " fullscreen" : ""}${!open ? " hidden-dock" : ""}`}
      style={{ height }}
      aria-label="Terminal workspace"
      aria-hidden={!open}
    >
      {!fullscreen && <div className="term-resize" onMouseDown={startResize} title="Drag to resize terminal" />}
      <div className="term-header">
        <div className="term-tabs">
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`term-tab${s.id === activeId ? " active" : ""}`}
            >
              <button
                type="button"
                className="term-tab-btn"
                onClick={() => onSelect(s.id)}
              >
                {s.kind === "agy" ? (
                  <IconSparkles size={13} />
                ) : s.kind === "container" ? (
                  <IconBox size={13} />
                ) : (
                  <IconTerminal size={13} />
                )}
                <span>{s.title}</span>
              </button>
              <button
                type="button"
                className="term-tab-close"
                aria-label={`Close ${s.title}`}
                onClick={() => onCloseTab(s.id)}
              >
                <IconClose size={12} />
              </button>
            </div>
          ))}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onNewHost} title="Open new host shell">
            <IconPlus size={13} /> Host shell
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onNewAgy} title="Launch Antigravity CLI">
            <IconSparkles size={13} /> Antigravity
          </button>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={() => {
              setFullscreen((f) => !f);
              setTick((t) => t + 1);
            }}
            title={fullscreen ? "Exit fullscreen" : "Maximize terminal"}
            aria-label={fullscreen ? "Exit fullscreen" : "Maximize terminal"}
          >
            {fullscreen ? <IconMinimize /> : <IconMaximize />}
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onHide}
            title="Minimize terminal (`)"
            aria-label="Minimize terminal"
          >
            <IconChevronDown />
          </button>
        </div>
      </div>
      <div className="term-stage">
        {sessions.map((s) => (
          <TerminalInstance
            key={s.id}
            spec={s}
            active={open && s.id === activeId}
            theme={theme}
            heightTick={tick}
            onAuthCheck={onAuthCheck}
          />
        ))}
      </div>
    </section>
  );
}

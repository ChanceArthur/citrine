import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "../api";
import { LogEntryDTO, LogSourceDTO } from "../types";
import { commas, logStamp } from "../format";
import {
  IconActivity,
  IconBox,
  IconChevronDown,
  IconScrollText,
  IconServer,
  IconTrash,
  IconWrap,
} from "../components/Icons";
import {
  Badge,
  Card,
  CopyButton,
  Dot,
  EmptyState,
  ErrorNotice,
  LoadingState,
  SearchInput,
} from "../components/Widgets";

const MAX_ENTRIES = 5000;

function displaySourceLabel(src: LogSourceDTO): string {
  if (!src.unit && !src.user) return "System Journal";
  if (!src.unit && src.user) return "User Session";
  return src.label;
}

function prioTag(prio: number): { label: string; cls: string } {
  if (prio <= 3) return { label: "ERR", cls: "bad" };
  if (prio === 4) return { label: "WARN", cls: "warn" };
  if (prio >= 7) return { label: "DBG", cls: "dim" };
  return { label: "INFO", cls: "info" };
}

export function LogsTab({
  initialSource,
  onClearInitial,
  onAuthCheck,
}: {
  initialSource: LogSourceDTO | null;
  onClearInitial: () => void;
  onAuthCheck: () => void;
}) {
  const [sources, setSources] = useState<LogSourceDTO[]>([
    { label: "Everything", unit: "", user: false },
    { label: "Mine", unit: "", user: true },
  ]);
  const [current, setCurrent] = useState<LogSourceDTO>(
    initialSource ?? { label: "Everything", unit: "", user: false },
  );
  const [sourceSearch, setSourceSearch] = useState("");
  const [prio, setPrio] = useState<0 | 4 | 3>(0);
  const [follow, setFollow] = useState(true);
  const [wrapLines, setWrapLines] = useState(true);
  const [filter, setFilter] = useState("");
  const [entries, setEntries] = useState<LogEntryDTO[]>([]);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState("");

  const streamRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const followRef = useRef(follow);
  followRef.current = follow;
  const onAuthCheckRef = useRef(onAuthCheck);
  onAuthCheckRef.current = onAuthCheck;

  useEffect(() => {
    void (async () => {
      try {
        const res = await apiGet<{ sources: LogSourceDTO[] }>("/api/logs/sources");
        if (res.sources?.length) {
          setSources((prev) => {
            const out = [...res.sources];
            for (const s of prev) {
              if (s.unit && !out.some((o) => o.unit === s.unit && o.user === s.user)) {
                out.push(s);
              }
            }
            return out;
          });
        }
      } catch {
        return;
      }
    })();
  }, []);

  useEffect(() => {
    if (!initialSource) return;
    setCurrent(initialSource);
    setSources((prev) => {
      if (prev.some((o) => o.unit === initialSource.unit && o.user === initialSource.user)) {
        return prev;
      }
      return [...prev, initialSource];
    });
    setFollow(true);
    onClearInitial();
  }, [initialSource, onClearInitial]);

  useEffect(() => {
    setEntries([]);
    setReady(false);
    setErr("");

    const params = new URLSearchParams();
    if (current.unit) params.set("unit", current.unit);
    if (current.user) params.set("user", "1");
    if (prio > 0) params.set("prio", String(prio));

    const es = new EventSource(`/api/logs/stream?${params.toString()}`);
    es.addEventListener("entries", (ev) => {
      try {
        const batch = JSON.parse((ev as MessageEvent).data) as LogEntryDTO[];
        setReady(true);
        if (batch.length > 0) {
          setEntries((prev) => {
            const next = prev.concat(batch);
            return next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next;
          });
        }
      } catch {
        return;
      }
    });
    es.addEventListener("error", (ev) => {
      const me = ev as MessageEvent;
      if (typeof me.data === "string" && me.data) {
        try {
          const parsed = JSON.parse(me.data) as { error?: string };
          if (parsed.error) setErr(parsed.error);
        } catch {
          return;
        }
      } else {
        onAuthCheckRef.current();
      }
    });
    return () => {
      es.close();
    };
  }, [current.unit, current.user, prio]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        filterRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const groupedSources = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    const match = (s: LogSourceDTO) =>
      !q ||
      displaySourceLabel(s).toLowerCase().includes(q) ||
      s.unit.toLowerCase().includes(q);

    const scopes = sources.filter((s) => !s.unit && match(s));
    const workloads = sources.filter((s) => Boolean(s.unit) && s.user && match(s));
    const hostUnits = sources.filter((s) => Boolean(s.unit) && !s.user && match(s));
    return { scopes, workloads, hostUnits };
  }, [sources, sourceSearch]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) => e.msg.toLowerCase().includes(q) || e.source.toLowerCase().includes(q),
    );
  }, [entries, filter]);

  const copyPayload = useMemo(() => {
    return visible
      .slice(-500)
      .map((e) => `${logStamp(e.at)} ${e.source ? `[${e.source}] ` : ""}${e.msg}`)
      .join("\n");
  }, [visible]);

  useEffect(() => {
    if (!followRef.current) return;
    const el = streamRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [visible.length]);

  const onScroll = () => {
    const el = streamRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    if (!atBottom && follow) {
      setFollow(false);
    } else if (atBottom && !follow) {
      setFollow(true);
    }
  };

  const jumpToLatest = () => {
    setFollow(true);
    if (streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  };

  const showSource = current.unit === "";

  const renderSourceBtn = (src: LogSourceDTO) => {
    const active = src.unit === current.unit && src.user === current.user;
    return (
      <button
        key={`${src.user ? "u:" : "s:"}${src.unit || src.label}`}
        type="button"
        className={`log-src-btn${active ? " active" : ""}`}
        onClick={() => {
          setCurrent(src);
          setFollow(true);
        }}
      >
        <span className="log-src-name">{displaySourceLabel(src)}</span>
      </button>
    );
  };

  return (
    <div className="logs-layout">
      <Card title="Log Sources" icon={<IconScrollText size={16} />} flush className="logs-sources-card">
        {sources.length > 5 && (
          <div style={{ padding: "10px 10px 4px" }}>
            <SearchInput
              value={sourceSearch}
              onChange={setSourceSearch}
              placeholder="Find unit…"
            />
          </div>
        )}
        <div className="logs-sidebar">
          {groupedSources.scopes.length > 0 && (
            <div className="log-src-group">
              <div className="log-src-group-label">
                <IconServer size={12} /> Scopes
              </div>
              {groupedSources.scopes.map(renderSourceBtn)}
            </div>
          )}

          {groupedSources.workloads.length > 0 && (
            <div className="log-src-group">
              <div className="log-src-group-label">
                <IconBox size={12} /> Containers & User
              </div>
              {groupedSources.workloads.map(renderSourceBtn)}
            </div>
          )}

          {groupedSources.hostUnits.length > 0 && (
            <div className="log-src-group">
              <div className="log-src-group-label">
                <IconActivity size={12} /> System Units
              </div>
              {groupedSources.hostUnits.map(renderSourceBtn)}
            </div>
          )}
        </div>
      </Card>

      <Card
        className="logs-viewer-card"
        title={displaySourceLabel(current)}
        sub={current.unit || (current.user ? "User systemd journal" : "Combined host & system journal")}
        flush
        actions={
          <div className="logs-toolbar">
            <SearchInput
              inputRef={filterRef}
              value={filter}
              onChange={setFilter}
              placeholder="Search messages… (/)"
            />

            <div className="segmented" role="group" aria-label="Log severity">
              {(
                [
                  [0, "All"],
                  [4, "Warn+"],
                  [3, "Errors"],
                ] as const
              ).map(([p, label]) => (
                <button
                  key={p}
                  type="button"
                  className={`seg-btn${prio === p ? " active" : ""}`}
                  aria-pressed={prio === p}
                  onClick={() => setPrio(p)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`btn btn-sm btn-icon${wrapLines ? " btn-accent-soft" : ""}`}
              aria-pressed={wrapLines}
              onClick={() => setWrapLines((w) => !w)}
              title={wrapLines ? "Disable line wrapping" : "Wrap long lines"}
              aria-label="Toggle line wrap"
            >
              <IconWrap size={14} />
            </button>

            {visible.length > 0 && <CopyButton value={copyPayload} label="Copy" />}

            {entries.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => setEntries([])}
                title="Clear loaded buffer"
                aria-label="Clear log buffer"
              >
                <IconTrash size={13} />
              </button>
            )}

            <button
              type="button"
              className={`btn btn-sm${follow ? " btn-ok-soft" : ""}`}
              aria-pressed={follow}
              onClick={() => {
                if (!follow) jumpToLatest();
                else setFollow(false);
              }}
            >
              <Dot level={follow ? "ok" : "warn"} pulse={follow} />
              <span>{follow ? "Live" : "Paused"}</span>
            </button>

            {visible.length > 0 && <Badge>{commas(visible.length)}</Badge>}
          </div>
        }
      >
        <div className="logs-stage">
          <div
            className={`logs-stream${wrapLines ? "" : " nowrap-lines"}`}
            ref={streamRef}
            onScroll={onScroll}
          >
            {err ? (
              <div style={{ padding: 14 }}>
                <ErrorNotice message={err} />
              </div>
            ) : !ready ? (
              <LoadingState label="Opening systemd journal stream…" />
            ) : visible.length === 0 ? (
              <EmptyState
                title={filter ? "No log lines match your filter" : "No journal entries in this stream"}
                description={
                  filter
                    ? "Clear or adjust the search term to view buffered lines."
                    : "New lines stream in automatically as activity occurs."
                }
              />
            ) : (
              visible.map((e, i) => {
                const tag = prioTag(e.prio);
                return (
                  <div key={i} className={`log-row ${tag.cls}`}>
                    <span className="log-ts">{logStamp(e.at)}</span>
                    <span className={`log-sev sev-${tag.cls}`}>{tag.label}</span>
                    {showSource && (
                      <button
                        type="button"
                        className="log-src-chip"
                        title={e.source ? `Filter by ${e.source}` : undefined}
                        onClick={() => {
                          if (e.source) setFilter((cur) => (cur === e.source ? "" : e.source));
                        }}
                      >
                        {e.source || "kernel"}
                      </button>
                    )}
                    <span className="log-msg">{e.msg}</span>
                  </div>
                );
              })
            )}
          </div>

          {!follow && visible.length > 0 && (
            <button type="button" className="logs-jump-btn" onClick={jumpToLatest}>
              <IconChevronDown size={14} />
              <span>Resume live tail</span>
            </button>
          )}
        </div>
      </Card>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "../api";
import { LogEntryDTO, LogSourceDTO } from "../types";
import { logStamp } from "../format";
import { Badge, Card, Dot, ErrorNotice, LoadingState } from "../components/Widgets";

const MAX_ENTRIES = 5000;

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
  const [prio, setPrio] = useState<0 | 4 | 3>(0);
  const [follow, setFollow] = useState(true);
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
        // ignore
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
        // ignore
      }
    });
    es.addEventListener("error", (ev) => {
      const me = ev as MessageEvent;
      if (typeof me.data === "string" && me.data) {
        try {
          const parsed = JSON.parse(me.data) as { error?: string };
          if (parsed.error) setErr(parsed.error);
        } catch {
          // ignore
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

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) => e.msg.toLowerCase().includes(q) || e.source.toLowerCase().includes(q),
    );
  }, [entries, filter]);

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
    }
  };

  const showSource = current.unit === "";

  return (
    <div className="logs-layout">
      <Card title="Source" flush>
        <div className="logs-sidebar">
          {sources.map((src) => {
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
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {src.label}
                </span>
                {src.user && src.unit && <span className="dim" style={{ fontSize: 10.5 }}>user</span>}
              </button>
            );
          })}
        </div>
      </Card>

      <Card
        title={current.label}
        sub={current.unit || undefined}
        flush
        actions={
          <>
            <input
              ref={filterRef}
              className="input input-sm"
              style={{ width: 170 }}
              placeholder="Filter logs… (/)"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="segmented" role="group" aria-label="Log priority">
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
                  onClick={() => setPrio(p)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`btn btn-sm${follow ? " btn-ok-soft" : ""}`}
              onClick={() => {
                setFollow((f) => {
                  const next = !f;
                  if (next && streamRef.current) {
                    streamRef.current.scrollTop = streamRef.current.scrollHeight;
                  }
                  return next;
                });
              }}
            >
              <Dot level={follow ? "ok" : "none"} />
              {follow ? "Live" : "Paused"}
            </button>
            {visible.length > 0 && <Badge>{visible.length}</Badge>}
          </>
        }
      >
        <div className="logs-stream" ref={streamRef} onScroll={onScroll}>
          {err ? (
            <ErrorNotice message={err} />
          ) : !ready ? (
            <LoadingState label="Reading the journal…" />
          ) : visible.length === 0 ? (
            <div className="dim">Nothing here</div>
          ) : (
            visible.map((e, i) => {
              const cls = e.prio <= 3 ? "bad" : e.prio === 4 ? "warn" : e.prio >= 7 ? "dim" : "";
              return (
                <div key={i} className={`log-row ${cls}`}>
                  <span className="log-ts">{logStamp(e.at)}</span>
                  {showSource && e.source && <span className="log-src">{e.source}</span>}
                  <span className="log-msg">{e.msg}</span>
                </div>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}

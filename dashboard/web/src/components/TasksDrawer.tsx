import { useEffect, useMemo, useRef, useState } from "react";
import { TaskDTO } from "../types";
import { elapsedMs, logStamp, stamp } from "../format";
import { IconAlertTriangle, IconCheckCircle, IconClose } from "./Icons";
import { Badge, CopyButton, EmptyState, Spinner } from "./Widgets";

export function TasksDrawer({
  tasks,
  nowTick,
  onClose,
}: {
  tasks: TaskDTO[];
  nowTick: number;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(
    tasks.length > 0 ? tasks[tasks.length - 1].id : null,
  );
  const logEndRef = useRef<HTMLDivElement>(null);

  const selected =
    tasks.find((t) => t.id === selectedId) ?? (tasks.length > 0 ? tasks[tasks.length - 1] : null);

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    }
  }, [selected, selectedId]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [selected?.lines.length, selected?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ordered = useMemo(() => [...tasks].reverse(), [tasks]);

  const taskDuration = (t: TaskDTO) => {
    if (t.running) {
      const startedMs = new Date(t.started).getTime();
      if (Number.isFinite(startedMs)) {
        return elapsedMs(Math.max(t.tookMs, nowTick - startedMs));
      }
    }
    return elapsedMs(t.tookMs);
  };

  const selectedTranscript = useMemo(() => {
    if (!selected) return "";
    return selected.lines.map((l) => `${logStamp(l.at)} ${l.text}`).join("\n");
  }, [selected]);

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Activity and background tasks">
        <div className="modal-head">
          <div className="modal-title-group">
            <div style={{ display: "flex", alignItems: "center", gap: "6px 10px", flexWrap: "wrap" }}>
              <h3 className="modal-title">Operations & Activity</h3>
              <Badge>{tasks.length} this session</Badge>
            </div>
            <p className="modal-sub">Detached systemd tasks triggered from this console</p>
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        {tasks.length === 0 ? (
          <div style={{ padding: 32 }}>
            <EmptyState
              title="No tasks have run yet"
              description="Container deployments, scrubs, backups, and OS operations stream their live systemd output here."
            />
          </div>
        ) : (
          <div className="drawer-body">
            <div className="task-list">
              {ordered.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`task-item${selected?.id === t.id ? " active" : ""}`}
                  onClick={() => setSelectedId(t.id)}
                >
                  <div className="task-item-head">
                    <span className="cell-main">{t.title}</span>
                    {t.running ? (
                      <Spinner size={13} />
                    ) : t.error ? (
                      <IconAlertTriangle size={14} className="lv-bad" />
                    ) : (
                      <IconCheckCircle size={14} className="lv-ok" />
                    )}
                  </div>
                  <div className="task-item-meta">
                    <span className="num">{taskDuration(t)}</span>
                    <span>·</span>
                    <span>{stamp(t.started)}</span>
                  </div>
                </button>
              ))}
            </div>

            {selected && (
              <div className="task-log-pane">
                <div className="task-log-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="card-title">{selected.title}</span>
                    {selected.running ? (
                      <Badge level="info">
                        <Spinner size={11} /> Running · {taskDuration(selected)}
                      </Badge>
                    ) : selected.error ? (
                      <Badge level="bad">Failed · {selected.error}</Badge>
                    ) : (
                      <Badge level="ok">Completed in {taskDuration(selected)}</Badge>
                    )}
                  </div>
                  {selected.lines.length > 0 && (
                    <CopyButton value={selectedTranscript} label="Copy output" />
                  )}
                </div>

                <div className="logs-stream" style={{ borderRadius: 0 }}>
                  {selected.lines.length === 0 ? (
                    <div className="dim" style={{ padding: 8 }}>
                      Waiting for unit output…
                    </div>
                  ) : (
                    selected.lines.map((l, i) => {
                      const cls =
                        l.prio <= 3
                          ? "bad"
                          : l.prio === 4
                            ? "warn"
                            : l.prio >= 7 || l.source === "systemd"
                              ? "dim"
                              : "";
                      return (
                        <div key={i} className={`log-row ${cls}`}>
                          <span className="log-ts">{logStamp(l.at)}</span>
                          <span className="log-msg">{l.text}</span>
                        </div>
                      );
                    })
                  )}
                  <div ref={logEndRef} />
                </div>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

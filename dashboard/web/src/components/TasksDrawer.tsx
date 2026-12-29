import { useEffect, useRef, useState } from "react";
import { TaskDTO } from "../types";
import { elapsedMs, logStamp } from "../format";
import { IconClose } from "./Icons";
import { Badge, Spinner } from "./Widgets";

export function TasksDrawer({
  tasks,
  onClose,
}: {
  tasks: TaskDTO[];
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

  const ordered = [...tasks].reverse();

  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-label="Tasks">
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <h3 className="modal-title">Tasks</h3>
            <span className="dim" style={{ fontSize: 12 }}>
              {tasks.length} this session
            </span>
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>

        {tasks.length === 0 ? (
          <div className="empty" style={{ padding: 24 }}>
            Nothing has run yet this session.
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
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span className="cell-main" style={{ fontSize: 12.5 }}>
                      {t.title}
                    </span>
                    {t.running ? (
                      <Spinner />
                    ) : t.error ? (
                      <span className="lv-bad">✗</span>
                    ) : (
                      <span className="lv-ok">✓</span>
                    )}
                  </div>
                  <div className="dim mono" style={{ fontSize: 11 }}>
                    {elapsedMs(t.tookMs)}
                  </div>
                </button>
              ))}
            </div>

            {selected && (
              <div className="task-log-pane">
                <div className="card-head" style={{ padding: "10px 14px" }}>
                  <div className="card-title-group">
                    <span className="card-title">{selected.title}</span>
                    {selected.running ? (
                      <Badge level="info">
                        <Spinner /> running
                      </Badge>
                    ) : selected.error ? (
                      <Badge level="bad">✗ {selected.error}</Badge>
                    ) : (
                      <Badge level="ok">✓ finished</Badge>
                    )}
                  </div>
                  <span className="dim mono" style={{ fontSize: 12 }}>
                    {elapsedMs(selected.tookMs)}
                  </span>
                </div>
                <div className="logs-stream" style={{ borderRadius: 0 }}>
                  {selected.lines.length === 0 ? (
                    <div className="dim">Waiting for output…</div>
                  ) : (
                    selected.lines.map((l, i) => {
                      const cls =
                        l.prio <= 3 ? "bad" : l.prio === 4 ? "warn" : l.prio >= 7 || l.source === "systemd" ? "dim" : "";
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

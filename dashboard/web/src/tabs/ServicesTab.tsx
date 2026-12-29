import { useState } from "react";
import { apiPost } from "../api";
import { LogSourceDTO, ServiceRowDTO, ServicesDTO } from "../types";
import { ago, clock } from "../format";
import { IconScrollText } from "../components/Icons";
import { ConfirmModal } from "../components/Modal";
import { Badge, Card, Dot, ErrorNotice, LoadingState, Spinner } from "../components/Widgets";

type SvcConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

export function ServicesTab({
  data,
  onRunAction,
  onOpenLogs,
}: {
  data?: ServicesDTO;
  onRunAction: (fn: () => Promise<void>) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
}) {
  const [confirm, setConfirm] = useState<SvcConfirm | null>(null);

  if (!data || data.loading) {
    return <LoadingState label="Reading systemd…" />;
  }
  if (data.error) {
    return <ErrorNotice prefix="Can't read systemd" message={data.error} />;
  }

  const ask = (row: ServiceRowDTO, action: "start" | "restart" | "stop") => {
    const label = row.target.replace(/\.(service|timer|socket|target|mount)$/, "");
    const title =
      action === "start"
        ? `Start ${label} now?`
        : action === "restart"
          ? `Restart ${label}?`
          : `Stop ${label}?`;
    const body =
      action === "start" ? row.warnStart : action === "restart" ? row.warnRestart : row.warnStop;
    const danger = action !== "start" || row.target === "citrine-reboot.service";
    setConfirm({
      title,
      body,
      confirmLabel: action[0].toUpperCase() + action.slice(1),
      danger,
      run: async () => {
        await apiPost("/api/services/action", {
          unit: row.id,
          user: row.user,
          action,
        });
      },
    });
  };

  const renderActions = (row: ServiceRowDTO) => (
    <div className="row-actions">
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        title="View logs"
        onClick={() =>
          onOpenLogs({
            label: row.target.replace(/\.(service|timer|socket|target|mount)$/, ""),
            unit: row.target,
            user: row.user,
          })
        }
      >
        <IconScrollText /> Logs
      </button>
      <button type="button" className="btn btn-sm" onClick={() => ask(row, "start")}>
        Start
      </button>
      <button type="button" className="btn btn-sm" onClick={() => ask(row, "restart")}>
        Restart
      </button>
      <button type="button" className="btn btn-sm btn-danger" onClick={() => ask(row, "stop")}>
        Stop
      </button>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {data.failed && data.failed.length > 0 && (
        <Card title="Failed" sub={`${data.failed.length} units`} flush>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>State</th>
                  <th>Since</th>
                  <th>Description</th>
                  <th className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.failed.map((row) => (
                  <tr key={`${row.user ? "u:" : ""}${row.id}`}>
                    <td className="cell-main">
                      {row.name}
                      {row.user && <span style={{ marginLeft: 6 }}><Badge>user</Badge></span>}
                    </td>
                    <td>
                      <span className={`cell-state lv-${row.level}`}>
                        <Dot level={row.level} />
                        {row.state}
                      </span>
                    </td>
                    <td className="mono cell-muted">{row.since ? ago(row.since) : "—"}</td>
                    <td className="cell-dim">{row.description}</td>
                    <td className="right">{renderActions(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {data.scheduled && data.scheduled.length > 0 && (
        <Card title="Scheduled" flush>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Timer</th>
                  <th>Next</th>
                  <th>Last run</th>
                  <th>Description</th>
                  <th className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.scheduled.map((row) => (
                  <tr key={`${row.user ? "u:" : ""}${row.id}`}>
                    <td className="cell-main">
                      {row.name}
                      {row.user && <span style={{ marginLeft: 6 }}><Badge>user</Badge></span>}
                    </td>
                    <td className="mono accent">{row.next ? clock(row.next) : <span className="dim">not scheduled</span>}</td>
                    <td>
                      <span className={`cell-state lv-${row.lastLevel ?? "none"}`}>
                        {row.runningNow ? <Spinner /> : <Dot level={row.lastLevel ?? "none"} />}
                        {row.lastText}
                      </span>
                    </td>
                    <td className="cell-dim">{row.description}</td>
                    <td className="right">{renderActions(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {data.services && data.services.length > 0 && (
        <Card title="Services" flush>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>State</th>
                  <th>Since</th>
                  <th>Description</th>
                  <th className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.services.map((row) => (
                  <tr key={`${row.user ? "u:" : ""}${row.id}`}>
                    <td className="cell-main">
                      {row.name}
                      {row.user && <span style={{ marginLeft: 6 }}><Badge>user</Badge></span>}
                    </td>
                    <td>
                      <span className={`cell-state lv-${row.level}`}>
                        <Dot level={row.level} />
                        {row.state}
                      </span>
                    </td>
                    <td className="mono cell-muted">{row.since ? ago(row.since) : "—"}</td>
                    <td className="cell-dim">{row.description}</td>
                    <td className="right">{renderActions(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {confirm && (
        <ConfirmModal
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const fn = confirm.run;
            setConfirm(null);
            onRunAction(fn);
          }}
        />
      )}
    </div>
  );
}

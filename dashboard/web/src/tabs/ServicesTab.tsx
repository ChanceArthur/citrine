import { useMemo, useState } from "react";
import { apiPost } from "../api";
import { LogSourceDTO, ServiceRowDTO, ServicesDTO } from "../types";
import { ago, clock, until } from "../format";
import {
  IconActivity,
  IconAlertTriangle,
  IconClock,
  IconPlay,
  IconRotate,
  IconScrollText,
  IconStop,
} from "../components/Icons";
import { ConfirmModal } from "../components/Modal";
import { Badge, Card, EmptyState, ErrorNotice, LoadingState, SearchInput, Spinner } from "../components/Widgets";

type SvcConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

type ScopeFilter = "all" | "timers" | "system" | "user";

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
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<ScopeFilter>("all");

  const scheduled = data?.scheduled ?? [];
  const services = data?.services ?? [];
  const failed = data?.failed ?? [];

  const matchesQuery = (row: ServiceRowDTO, q: string) => {
    if (!q) return true;
    const hay = `${row.name} ${row.id} ${row.target} ${row.description ?? ""} ${row.state ?? ""}`.toLowerCase();
    return hay.includes(q);
  };

  const filteredScheduled = useMemo(() => {
    if (scope === "system") return scheduled.filter((r) => !r.user && matchesQuery(r, search.trim().toLowerCase()));
    if (scope === "user") return scheduled.filter((r) => r.user && matchesQuery(r, search.trim().toLowerCase()));
    return scheduled.filter((r) => matchesQuery(r, search.trim().toLowerCase()));
  }, [scheduled, scope, search]);

  const filteredServices = useMemo(() => {
    if (scope === "timers") return [];
    const q = search.trim().toLowerCase();
    return services.filter((r) => {
      if (scope === "system" && r.user) return false;
      if (scope === "user" && !r.user) return false;
      return matchesQuery(r, q);
    });
  }, [services, scope, search]);

  if (!data || data.loading) {
    return <LoadingState label="Querying systemd manager…" />;
  }
  if (data.error) {
    return <ErrorNotice prefix="Unable to read systemd units" message={data.error} />;
  }

  const ask = (row: ServiceRowDTO, action: "start" | "restart" | "stop") => {
    const label = row.target.replace(/\.(service|timer|socket|target|mount)$/, "");
    const title =
      action === "start"
        ? row.timer
          ? `Run ${label} now?`
          : `Start ${label}?`
        : action === "restart"
          ? `Restart ${label}?`
          : `Stop ${label}?`;
    const body =
      action === "start" ? row.warnStart : action === "restart" ? row.warnRestart : row.warnStop;
    const danger = action !== "start" || row.target === "citrine-reboot.service";
    setConfirm({
      title,
      body,
      confirmLabel: action === "start" && row.timer ? "Run now" : action[0].toUpperCase() + action.slice(1),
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

  const openUnitLogs = (row: ServiceRowDTO) =>
    onOpenLogs({
      label: row.target.replace(/\.(service|timer|socket|target|mount)$/, ""),
      unit: row.target,
      user: row.user,
    });

  return (
    <div className="page-stack">
      {failed.length > 0 && (
        <Card
          className="card-danger-outline"
          title="Failed Systemd Units"
          sub={`${failed.length} ${failed.length === 1 ? "unit requires" : "units require"} attention`}
          icon={<IconAlertTriangle size={18} className="lv-bad" />}
          flush
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>State</th>
                  <th>Failed</th>
                  <th className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {failed.map((row) => (
                  <tr key={`f:${row.user ? "u:" : ""}${row.id}`}>
                    <td>
                      <div className="unit-cell">
                        <div className="unit-cell-top">
                          <span className="cell-main">{row.name}</span>
                          <Badge level={row.user ? "accent" : "none"}>
                            {row.user ? "User" : "System"}
                          </Badge>
                        </div>
                        {row.description && <div className="unit-cell-desc">{row.description}</div>}
                      </div>
                    </td>
                    <td>
                      <Badge level="bad" dot>
                        {row.state || "failed"}
                      </Badge>
                    </td>
                    <td className="num cell-muted nowrap">{row.since ? ago(row.since) : "—"}</td>
                    <td className="right">
                      <div className="row-actions">
                        <button type="button" className="btn btn-sm" onClick={() => openUnitLogs(row)}>
                          <IconScrollText size={13} /> Logs
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={() => ask(row, "restart")}
                        >
                          <IconRotate size={13} /> Restart
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => ask(row, "stop")}
                        >
                          <IconStop size={13} /> Stop
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <div className="control-bar">
        <div className="control-bar-left">
          <div className="segmented" role="group" aria-label="Unit category">
            <button
              type="button"
              className={`seg-btn${scope === "all" ? " active" : ""}`}
              aria-pressed={scope === "all"}
              onClick={() => setScope("all")}
            >
              All Units
            </button>
            <button
              type="button"
              className={`seg-btn${scope === "timers" ? " active" : ""}`}
              aria-pressed={scope === "timers"}
              onClick={() => setScope("timers")}
            >
              Scheduled Jobs <span className="seg-count">{scheduled.length}</span>
            </button>
            <button
              type="button"
              className={`seg-btn${scope === "system" ? " active" : ""}`}
              aria-pressed={scope === "system"}
              onClick={() => setScope("system")}
            >
              System
            </button>
            <button
              type="button"
              className={`seg-btn${scope === "user" ? " active" : ""}`}
              aria-pressed={scope === "user"}
              onClick={() => setScope("user")}
            >
              User Session
            </button>
          </div>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Filter services or timers…"
          />
        </div>
      </div>

      {filteredScheduled.length > 0 && (
        <Card
          title="Scheduled Jobs"
          sub="Automated maintenance, site sync, and update timers"
          icon={<IconClock size={17} />}
          flush
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Next Trigger</th>
                  <th>Last Outcome</th>
                  <th className="right">Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredScheduled.map((row) => (
                  <tr key={`t:${row.user ? "u:" : ""}${row.id}`}>
                    <td>
                      <div className="unit-cell">
                        <div className="unit-cell-top">
                          <span className="cell-main">{row.name}</span>
                          {row.user && <Badge level="accent">User</Badge>}
                        </div>
                        <div className="unit-cell-desc">
                          {row.description || <span className="mono">{row.target}</span>}
                        </div>
                      </div>
                    </td>
                    <td>
                      {row.next ? (
                        <div className="schedule-cell">
                          <span className="cell-main num">{until(row.next)}</span>
                          <span className="cell-dim num">{clock(row.next)}</span>
                        </div>
                      ) : (
                        <span className="dim">Not scheduled</span>
                      )}
                    </td>
                    <td>
                      <Badge level={row.lastLevel ?? "none"} dot={!row.runningNow}>
                        {row.runningNow && <Spinner size={11} />}
                        {row.lastText || "Idle"}
                      </Badge>
                    </td>
                    <td className="right">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => openUnitLogs(row)}
                          title="Inspect unit journal"
                        >
                          <IconScrollText size={13} /> Logs
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-accent-soft"
                          onClick={() => ask(row, "start")}
                        >
                          <IconPlay size={12} /> Run now
                        </button>
                        {row.runningNow && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => ask(row, "stop")}
                          >
                            <IconStop size={12} /> Stop
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {scope !== "timers" && filteredServices.length > 0 && (
        <Card
          title="Services & Daemons"
          sub="Core Citrine units, container infrastructure, and Tailscale services"
          icon={<IconActivity size={17} />}
          flush
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Status</th>
                  <th>Active Since</th>
                  <th className="right">Controls</th>
                </tr>
              </thead>
              <tbody>
                {filteredServices.map((row) => (
                  <tr key={`s:${row.user ? "u:" : ""}${row.id}`}>
                    <td>
                      <div className="unit-cell">
                        <div className="unit-cell-top">
                          <span className="cell-main">{row.name}</span>
                          {row.user && <Badge level="accent">User</Badge>}
                          <span className="mono cell-dim" style={{ fontSize: 11.5 }}>
                            {row.id}
                          </span>
                        </div>
                        {row.description && <div className="unit-cell-desc">{row.description}</div>}
                      </div>
                    </td>
                    <td>
                      <Badge level={row.level} dot>
                        {row.state}
                      </Badge>
                    </td>
                    <td className="num cell-muted nowrap">{row.since ? ago(row.since) : "—"}</td>
                    <td className="right">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => openUnitLogs(row)}
                        >
                          <IconScrollText size={13} /> Logs
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => ask(row, "start")}>
                          <IconPlay size={12} /> Start
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => ask(row, "restart")}>
                          <IconRotate size={12} /> Restart
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => ask(row, "stop")}
                        >
                          <IconStop size={12} /> Stop
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {filteredScheduled.length === 0 && filteredServices.length === 0 && (
        <Card>
          <EmptyState
            title="No matching units"
            description="Try clearing your search filter or switching unit categories."
          />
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

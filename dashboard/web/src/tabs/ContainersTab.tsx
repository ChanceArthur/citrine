import { useEffect, useState } from "react";
import { AuthRequiredError, apiPost } from "../api";
import { ContainerDTO, ContainersDTO, LogSourceDTO } from "../types";
import { ago, plural, size, spanSec } from "../format";
import { IconPlus, IconScrollText, IconTerminal } from "../components/Icons";
import { ConfirmModal, InstallAppModal } from "../components/Modal";
import { Badge, Card, Dot, ErrorNotice, LoadingState, Spinner } from "../components/Widgets";

type PendingConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

export function ContainersTab({
  data,
  onRunAction,
  onNotify,
  onOpenLogs,
  onOpenContainerTerminal,
}: {
  data?: ContainersDTO;
  onRunAction: (fn: () => Promise<void>) => void;
  onNotify: (level: "ok" | "info" | "warn" | "bad", text: string) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
  onOpenContainerTerminal: (name: string) => void;
}) {
  const [selectedName, setSelectedName] = useState<string>("");
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  const items = data?.items ?? [];
  const selected: ContainerDTO | undefined =
    items.find((c) => c.name === selectedName) ?? items[0];

  useEffect(() => {
    if (selected && selected.name !== selectedName) {
      setSelectedName(selected.name);
    }
  }, [selected, selectedName]);

  if (!data || data.loading) {
    return <LoadingState label="Reading containers…" />;
  }
  if (data.error) {
    return <ErrorNotice prefix="Can't read containers" message={data.error} />;
  }

  const runCheck = async () => {
    if (checking) return;
    setChecking(true);
    onNotify("info", "Asking the registries what's new…");
    try {
      const res = await apiPost<{ waiting: string[] }>("/api/containers/check");
      const waiting = res.waiting ?? [];
      if (waiting.length === 0) {
        onNotify("ok", "Everything's current");
      } else {
        onNotify("info", `${plural(waiting.length, "update", "updates")} waiting: ${waiting.join(", ")}`);
      }
    } catch (e) {
      if (e instanceof AuthRequiredError) return;
      onNotify("bad", `Couldn't check: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const askPull = (ct: ContainerDTO) => {
    if (ct.actionKind === "build") {
      setConfirm({
        title: `Build ${ct.name}?`,
        body: `Fetches the site and builds ${ct.buildName} if its folder changed since the image ${ct.name} runs, then restarts it on the new one. ${ct.impact ?? ""}`,
        confirmLabel: "Build",
        run: async () => {
          await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
        },
      });
      return;
    }
    if (ct.actionKind === "deploy") {
      setConfirm({
        title: `Deploy ${ct.name}?`,
        body: `Pulls ${ct.shortImage} and restarts it, keeping the old image as :previous. ${ct.impact ?? ""}`,
        confirmLabel: "Deploy",
        run: async () => {
          await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
        },
      });
      return;
    }
    setConfirm({
      title: `Pull ${ct.name}?`,
      body: `Pulls ${ct.image} and restarts it. ${ct.impact ?? ""}`,
      confirmLabel: "Pull",
      run: async () => {
        await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
      },
    });
  };

  const askRemoveApp = (ct: ContainerDTO) => {
    if (!ct.app) return;
    const ia = ct.app;
    let body = "Stops it and removes its units and images.";
    if (ia.containers.length > 1) {
      body = `Stops ${ia.containers.join(", ")} and removes their units and images.`;
    }
    if (ia.join.length > 0) {
      body += ` Restarts ${ia.join.join(", ")} without its network.`;
    }
    if (ia.serve.length > 0) {
      body += ` Stops serving its tailnet ${plural(ia.serve.length, "port", "ports")}.`;
    }
    body += " What it kept on the pool stays.";
    setConfirm({
      title: `Remove ${ia.name}?`,
      body,
      confirmLabel: "Remove",
      danger: true,
      run: async () => {
        await apiPost("/api/apps/remove", { name: ia.name });
      },
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="toolbar">
        <div className="toolbar-group">
          <span className="muted" style={{ fontSize: 12.5 }}>
            {plural(items.length, "quadlet", "quadlets")} in <code className="dim">{data.quadletsDir}</code>
          </span>
        </div>
        <div className="toolbar-group">
          <button
            type="button"
            className="btn"
            disabled={checking || data.checking}
            onClick={() => void runCheck()}
          >
            {(checking || data.checking) && <Spinner />}
            Check updates
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              setConfirm({
                title: "Update every container?",
                body: "Pulls each image marked AutoUpdate=registry and restarts the ones that changed. The rest are left alone.",
                confirmLabel: "Update",
                run: async () => {
                  await apiPost("/api/containers/update-all");
                },
              })
            }
          >
            Update all
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setInstallOpen(true)}>
            <IconPlus /> Install app
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <Card title="Containers">
          <div className="empty">No quadlets in {data.quadletsDir}</div>
        </Card>
      ) : (
        <div className="split-master">
          <Card title="Containers" flush>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Container</th>
                    <th>State</th>
                    <th>Up</th>
                    <th className="right">CPU</th>
                    <th className="right">Memory</th>
                    <th>Image</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((ct) => (
                    <tr
                      key={ct.name}
                      className={`clickable${selected?.name === ct.name ? " selected" : ""}`}
                      onClick={() => setSelectedName(ct.name)}
                    >
                      <td className="cell-main">{ct.name}</td>
                      <td>
                        <span className={`cell-state lv-${ct.level}`}>
                          <Dot level={ct.level} />
                          {ct.state}
                        </span>
                      </td>
                      <td className="mono cell-muted">
                        {ct.upSec > 0 ? spanSec(ct.upSec) : "—"}
                      </td>
                      <td className="right mono cell-muted">
                        {ct.hasStats ? `${(ct.cpu * 100).toFixed(1)}%` : "—"}
                      </td>
                      <td className="right mono cell-muted">
                        {ct.hasStats ? size(ct.mem) : "—"}
                      </td>
                      <td className="mono cell-trunc" title={ct.image}>
                        {ct.pending === "pending" && (
                          <span className="lv-info" style={{ marginRight: 5 }} title="Update waiting">
                            ↑
                          </span>
                        )}
                        <span className="cell-muted">{ct.shortImage}</span>
                        {ct.imageCreated && (
                          <span className="cell-dim"> · {spanSec((Date.now() - new Date(ct.imageCreated).getTime()) / 1000)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {selected && (
            <Card
              title={selected.name}
              sub={selected.unit}
              actions={
                <Badge level={selected.level}>
                  <Dot level={selected.level} />
                  {selected.state}
                </Badge>
              }
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenLogs({ label: selected.name, unit: selected.unit, user: true })}
                >
                  <IconScrollText /> Logs
                </button>
                {selected.running && (
                  <button
                    type="button"
                    className="btn btn-sm btn-accent-soft"
                    onClick={() => onOpenContainerTerminal(selected.name)}
                  >
                    <IconTerminal /> Terminal
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setConfirm({
                      title: `Restart ${selected.name}?`,
                      body: selected.impact || "It's briefly unavailable.",
                      confirmLabel: "Restart",
                      run: async () => {
                        await apiPost("/api/containers/action", { name: selected.name, action: "restart" });
                      },
                    })
                  }
                >
                  Restart
                </button>
                {selected.running || selected.active === "active" || selected.active === "activating" ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      setConfirm({
                        title: `Stop ${selected.name}?`,
                        body: `${selected.impact || "It's briefly unavailable."} It stays down until you start it or the machine reboots.`,
                        confirmLabel: "Stop",
                        danger: true,
                        run: async () => {
                          await apiPost("/api/containers/action", { name: selected.name, action: "stop" });
                        },
                      })
                    }
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-ok-soft"
                    onClick={() =>
                      onRunAction(async () => {
                        await apiPost("/api/containers/action", { name: selected.name, action: "start" });
                      })
                    }
                  >
                    Start
                  </button>
                )}
                <button type="button" className="btn btn-sm" onClick={() => askPull(selected)}>
                  {selected.actionKind === "build"
                    ? "Build & restart"
                    : selected.actionKind === "deploy"
                      ? "Deploy"
                      : "Pull & restart"}
                </button>
                {selected.canRollback && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      setConfirm({
                        title: `Roll ${selected.name} back?`,
                        body: "Points :latest at the image the last deploy or build replaced and restarts it. The next deploy, build or auto-update moves it forward again.",
                        confirmLabel: "Roll back",
                        danger: true,
                        run: async () => {
                          await apiPost("/api/containers/action", { name: selected.name, action: "rollback" });
                        },
                      })
                    }
                  >
                    Roll back
                  </button>
                )}
                {selected.app && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => askRemoveApp(selected)}
                  >
                    Remove app
                  </button>
                )}
              </div>

              <div className="kv-grid" style={{ paddingTop: 6, borderTop: "1px solid var(--border)" }}>
                <span className="kv-k">image</span>
                <span className="kv-v mono">
                  {selected.image}
                  {selected.imageCreated && <span className="dim"> · built {ago(selected.imageCreated)}</span>}
                  {selected.imageDigest && <span className="dim"> · {selected.imageDigest}</span>}
                  {selected.pending === "pending" && (
                    <span style={{ marginLeft: 8 }}>
                      <Badge level="info">update waiting</Badge>
                    </span>
                  )}
                  {selected.pending === "false" && <span className="dim"> · current</span>}
                </span>

                <span className="kv-k">unit</span>
                <span className="kv-v">
                  <span className="mono">{selected.unit}</span> {selected.active}
                  {selected.subState && <span className="dim"> ({selected.subState})</span>}
                  {selected.since && <span className="dim"> since {ago(selected.since)}</span>}
                  {selected.restarts > 0 && (
                    <span className="lv-warn"> · restarted {selected.restarts}×</span>
                  )}
                </span>

                {selected.hasStats && selected.pids > 0 && (
                  <>
                    <span className="kv-k">load</span>
                    <span className="kv-v mono">
                      {(selected.cpu * 100).toFixed(1)}% cpu · {size(selected.mem)} · {selected.pids} processes
                    </span>
                  </>
                )}

                {selected.ports && selected.ports.length > 0 && (
                  <>
                    <span className="kv-k">ports</span>
                    <span className="kv-v mono">{selected.ports.join(", ")}</span>
                  </>
                )}

                <span className="kv-k">networks</span>
                <span className="kv-v">
                  {selected.networks?.length ? selected.networks.join(", ") : "—"}
                  <span className="dim">
                    {" · "}
                    {selected.autoUpdate ? `auto-update ${selected.autoUpdate}` : "updated by hand"}
                  </span>
                </span>

                {selected.app && (
                  <>
                    <span className="kv-k">app</span>
                    <span className="kv-v">
                      {selected.app.name}
                      {selected.app.containers.length > 1 && (
                        <span className="dim"> · {selected.app.containers.join(", ")}</span>
                      )}
                    </span>
                  </>
                )}

                {selected.description && (
                  <>
                    <span className="kv-k">about</span>
                    <span className="kv-v">{selected.description}</span>
                  </>
                )}
              </div>
            </Card>
          )}
        </div>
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

      {installOpen && (
        <InstallAppModal onRunAction={onRunAction} onClose={() => setInstallOpen(false)} />
      )}
    </div>
  );
}

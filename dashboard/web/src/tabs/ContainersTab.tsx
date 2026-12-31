import { useEffect, useMemo, useState } from "react";
import { AuthRequiredError, apiPost } from "../api";
import { ContainerDTO, ContainersDTO, LogSourceDTO } from "../types";
import { ago, plural, size, spanSec } from "../format";
import {
  IconBox,
  IconGrid,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconRotate,
  IconRows,
  IconScrollText,
  IconStop,
  IconTerminal,
  IconTrash,
} from "../components/Icons";
import { ConfirmModal } from "../components/Modal";
import {
  Badge,
  Card,
  CopyCode,
  Dot,
  EmptyState,
  ErrorNotice,
  LoadingState,
  ProgressBar,
  SearchInput,
  Spinner,
} from "../components/Widgets";

type PendingConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

type FilterMode = "all" | "running" | "updates" | "attention";

export function ContainersTab({
  data,
  focusContainer,
  onClearFocus,
  onRunAction,
  onNotify,
  onOpenLogs,
  onOpenContainerTerminal,
  onOpenInstallApp,
}: {
  data?: ContainersDTO;
  focusContainer?: string | null;
  onClearFocus?: () => void;
  onRunAction: (fn: () => Promise<void>) => void;
  onNotify: (level: "ok" | "info" | "warn" | "bad", text: string) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
  onOpenContainerTerminal: (name: string) => void;
  onOpenInstallApp: () => void;
}) {
  const [selectedName, setSelectedName] = useState<string>("");
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [checking, setChecking] = useState(false);

  const items = data?.items ?? [];

  useEffect(() => {
    if (focusContainer) {
      setSelectedName(focusContainer);
      setFilterMode("all");
      setSearch("");
      onClearFocus?.();
    }
  }, [focusContainer, onClearFocus]);

  const counts = useMemo(() => {
    let running = 0;
    let updates = 0;
    let attention = 0;
    for (const c of items) {
      if (c.running) running++;
      if (c.pending === "pending") updates++;
      if (c.level !== "ok") attention++;
    }
    return { running, updates, attention };
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((c) => {
      if (filterMode === "running" && !c.running) return false;
      if (filterMode === "updates" && c.pending !== "pending") return false;
      if (filterMode === "attention" && c.level === "ok") return false;
      if (!q) return true;
      const hay = [
        c.name,
        c.unit,
        c.image,
        c.shortImage,
        c.state,
        c.app?.name ?? "",
        ...(c.networks ?? []),
        ...(c.ports ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, filterMode, search]);

  const selected: ContainerDTO | undefined =
    items.find((c) => c.name === selectedName) ?? filtered[0] ?? items[0];

  useEffect(() => {
    if (selected && selected.name !== selectedName) {
      setSelectedName(selected.name);
    }
  }, [selected, selectedName]);

  if (!data || data.loading) {
    return <LoadingState label="Inspecting Podman quadlets and running containers…" />;
  }
  if (data.error) {
    return <ErrorNotice prefix="Unable to read containers" message={data.error} />;
  }

  const runCheck = async () => {
    if (checking) return;
    setChecking(true);
    onNotify("info", "Checking container registries for image updates…");
    try {
      const res = await apiPost<{ waiting: string[] }>("/api/containers/check");
      const waiting = res.waiting ?? [];
      if (waiting.length === 0) {
        onNotify("ok", "All container images are up to date");
      } else {
        onNotify("info", `${plural(waiting.length, "update", "updates")} available: ${waiting.join(", ")}`);
      }
    } catch (e) {
      if (e instanceof AuthRequiredError) return;
      onNotify("bad", `Update check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const askPull = (ct: ContainerDTO) => {
    if (ct.actionKind === "build") {
      setConfirm({
        title: `Build and restart ${ct.name}?`,
        body: `Syncs the site repository, rebuilds ${ct.buildName} if its source directory changed, and restarts ${ct.name} on the new image. ${ct.impact ?? ""}`,
        confirmLabel: "Build & restart",
        run: async () => {
          await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
        },
      });
      return;
    }
    if (ct.actionKind === "deploy") {
      setConfirm({
        title: `Deploy latest ${ct.name}?`,
        body: `Pulls ${ct.shortImage} and restarts the container while preserving the current image as :previous for instant rollback. ${ct.impact ?? ""}`,
        confirmLabel: "Deploy",
        run: async () => {
          await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
        },
      });
      return;
    }
    setConfirm({
      title: `Pull and restart ${ct.name}?`,
      body: `Pulls the latest image from ${ct.image} and restarts ${ct.name}. ${ct.impact ?? ""}`,
      confirmLabel: "Pull & restart",
      run: async () => {
        await apiPost("/api/containers/action", { name: ct.name, action: "pull" });
      },
    });
  };

  const askRemoveApp = (ct: ContainerDTO) => {
    if (!ct.app) return;
    const ia = ct.app;
    let body = "Stops the app and removes its generated Quadlet units and images.";
    if (ia.containers.length > 1) {
      body = `Stops ${ia.containers.join(", ")} and removes their generated units and images.`;
    }
    if (ia.join.length > 0) {
      body += ` Restarts ${ia.join.join(", ")} detached from its network.`;
    }
    if (ia.serve.length > 0) {
      body += ` Unpublishes its Tailscale Serve ${plural(ia.serve.length, "port", "ports")}.`;
    }
    body += " Application data stored on the pool is preserved.";
    setConfirm({
      title: `Remove installed app "${ia.name}"?`,
      body,
      confirmLabel: "Remove app",
      danger: true,
      run: async () => {
        await apiPost("/api/apps/remove", { name: ia.name });
      },
    });
  };

  return (
    <div className="page-stack">
      <div className="control-bar">
        <div className="control-bar-left">
          <div className="segmented" role="group" aria-label="Filter containers">
            <button
              type="button"
              className={`seg-btn${filterMode === "all" ? " active" : ""}`}
              aria-pressed={filterMode === "all"}
              onClick={() => setFilterMode("all")}
            >
              All <span className="seg-count">{items.length}</span>
            </button>
            <button
              type="button"
              className={`seg-btn${filterMode === "running" ? " active" : ""}`}
              aria-pressed={filterMode === "running"}
              onClick={() => setFilterMode("running")}
            >
              Running <span className="seg-count">{counts.running}</span>
            </button>
            {counts.updates > 0 && (
              <button
                type="button"
                className={`seg-btn${filterMode === "updates" ? " active" : ""}`}
                aria-pressed={filterMode === "updates"}
                onClick={() => setFilterMode("updates")}
              >
                Updates <span className="seg-count info">{counts.updates}</span>
              </button>
            )}
            {counts.attention > 0 && (
              <button
                type="button"
                className={`seg-btn${filterMode === "attention" ? " active" : ""}`}
                aria-pressed={filterMode === "attention"}
                onClick={() => setFilterMode("attention")}
              >
                Attention <span className="seg-count warn">{counts.attention}</span>
              </button>
            )}
          </div>

          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Filter workloads…"
          />
        </div>

        <div className="control-bar-right">
          <div className="segmented" role="group" aria-label="View layout">
            <button
              type="button"
              className={`seg-btn icon-only${viewMode === "cards" ? " active" : ""}`}
              aria-pressed={viewMode === "cards"}
              onClick={() => setViewMode("cards")}
              title="Card view"
              aria-label="Card view"
            >
              <IconGrid size={14} />
            </button>
            <button
              type="button"
              className={`seg-btn icon-only${viewMode === "table" ? " active" : ""}`}
              aria-pressed={viewMode === "table"}
              onClick={() => setViewMode("table")}
              title="Table view"
              aria-label="Table view"
            >
              <IconRows size={14} />
            </button>
          </div>

          <button
            type="button"
            className="btn"
            disabled={checking || data.checking}
            onClick={() => void runCheck()}
          >
            {checking || data.checking ? <Spinner size={13} /> : <IconRefresh size={14} />}
            <span>Check updates</span>
          </button>

          <button
            type="button"
            className="btn"
            onClick={() =>
              setConfirm({
                title: "Update all auto-managed containers?",
                body: "Pulls newer images for every quadlet configured with AutoUpdate=registry and restarts containers whose image changed.",
                confirmLabel: "Update all",
                run: async () => {
                  await apiPost("/api/containers/update-all");
                },
              })
            }
          >
            Update all
          </button>

          <button type="button" className="btn btn-primary" onClick={onOpenInstallApp}>
            <IconPlus size={14} />
            <span>Install app</span>
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <Card>
          <EmptyState
            icon={<IconBox size={26} />}
            title="No container quadlets configured"
            description={
              <span>
                No Quadlet definitions were found in <code className="inline-code">{data.quadletsDir}</code>.
              </span>
            }
            action={
              <button type="button" className="btn btn-primary" onClick={onOpenInstallApp}>
                <IconPlus size={14} /> Install first app
              </button>
            }
          />
        </Card>
      ) : (
        <div className="split-master">
          <div>
            {filtered.length === 0 ? (
              <Card>
                <EmptyState
                  title="No matching containers"
                  description="Adjust your search query or status filter to see workloads."
                  action={
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setSearch("");
                        setFilterMode("all");
                      }}
                    >
                      Reset filters
                    </button>
                  }
                />
              </Card>
            ) : viewMode === "cards" ? (
              <div className="workload-cards">
                {filtered.map((ct) => {
                  const isSelected = selected?.name === ct.name;
                  return (
                    <div
                      key={ct.name}
                      role="button"
                      tabIndex={0}
                      className={`workload-card${isSelected ? " selected" : ""}`}
                      onClick={() => setSelectedName(ct.name)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedName(ct.name);
                        }
                      }}
                    >
                      <div className="workload-card-head">
                        <div className="workload-title-row">
                          <Dot level={ct.level} pulse={ct.running} />
                          <span className="workload-name">{ct.name}</span>
                          {ct.app && <Badge level="accent">{ct.app.name}</Badge>}
                          {ct.pending === "pending" && <Badge level="info">Update ready</Badge>}
                        </div>
                        <Badge level={ct.level}>{ct.state}</Badge>
                      </div>

                      <div className="workload-image mono" title={ct.image}>
                        {ct.shortImage}
                        {ct.imageCreated && (
                          <span className="dim"> · built {ago(ct.imageCreated)}</span>
                        )}
                      </div>

                      <div className="workload-metrics">
                        <div className="workload-stat">
                          <span className="workload-stat-k">Uptime</span>
                          <span className="workload-stat-v num">
                            {ct.upSec > 0 ? spanSec(ct.upSec) : "—"}
                          </span>
                        </div>
                        <div className="workload-stat">
                          <span className="workload-stat-k">CPU</span>
                          <span className="workload-stat-v num">
                            {ct.hasStats ? `${(ct.cpu * 100).toFixed(1)}%` : "—"}
                          </span>
                        </div>
                        <div className="workload-stat">
                          <span className="workload-stat-k">Memory</span>
                          <span className="workload-stat-v num">
                            {ct.hasStats ? size(ct.mem) : "—"}
                          </span>
                        </div>
                        <div className="workload-stat-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            title={`Logs for ${ct.name}`}
                            onClick={() => onOpenLogs({ label: ct.name, unit: ct.unit, user: true })}
                          >
                            <IconScrollText size={13} />
                            <span>Logs</span>
                          </button>
                          {ct.running && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              title={`Open shell in ${ct.name}`}
                              onClick={() => onOpenContainerTerminal(ct.name)}
                            >
                              <IconTerminal size={13} />
                              <span>Shell</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Card flush>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Workload</th>
                        <th>Status</th>
                        <th>Uptime</th>
                        <th className="right">CPU</th>
                        <th className="right">Memory</th>
                        <th>Image</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((ct) => (
                        <tr
                          key={ct.name}
                          className={`clickable${selected?.name === ct.name ? " selected" : ""}`}
                          onClick={() => setSelectedName(ct.name)}
                        >
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                              <span className="cell-main">{ct.name}</span>
                              {ct.app && <Badge level="accent">{ct.app.name}</Badge>}
                              {ct.pending === "pending" && <Badge level="info">Update</Badge>}
                            </div>
                          </td>
                          <td>
                            <Badge level={ct.level} dot>
                              {ct.state}
                            </Badge>
                          </td>
                          <td className="num cell-muted">{ct.upSec > 0 ? spanSec(ct.upSec) : "—"}</td>
                          <td className="right num cell-muted">
                            {ct.hasStats ? `${(ct.cpu * 100).toFixed(1)}%` : "—"}
                          </td>
                          <td className="right num cell-muted">
                            {ct.hasStats ? size(ct.mem) : "—"}
                          </td>
                          <td className="mono cell-trunc" title={ct.image}>
                            <span className="cell-muted">{ct.shortImage}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
          </div>

          {selected && (
            <Card
              className="inspector-card"
              title={selected.name}
              sub={selected.description || selected.unit}
              icon={<IconBox size={18} />}
              actions={
                <Badge level={selected.level} dot>
                  {selected.state}
                </Badge>
              }
            >
              <div className="inspector-actions">
                <button
                  type="button"
                  className={`btn btn-sm ${selected.pending === "pending" ? "btn-primary" : "btn-accent-soft"}`}
                  onClick={() => askPull(selected)}
                >
                  {selected.actionKind === "build"
                    ? "Build & restart"
                    : selected.actionKind === "deploy"
                      ? "Deploy latest"
                      : "Pull & restart"}
                </button>

                {selected.running || selected.active === "active" || selected.active === "activating" ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setConfirm({
                          title: `Restart ${selected.name}?`,
                          body: selected.impact || "The workload will be briefly unavailable while restarting.",
                          confirmLabel: "Restart",
                          run: async () => {
                            await apiPost("/api/containers/action", { name: selected.name, action: "restart" });
                          },
                        })
                      }
                    >
                      <IconRotate size={13} /> Restart
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() =>
                        setConfirm({
                          title: `Stop ${selected.name}?`,
                          body: `${selected.impact || "The workload will stop."} It remains stopped until started manually or the host reboots.`,
                          confirmLabel: "Stop",
                          danger: true,
                          run: async () => {
                            await apiPost("/api/containers/action", { name: selected.name, action: "stop" });
                          },
                        })
                      }
                    >
                      <IconStop size={13} /> Stop
                    </button>
                  </>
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
                    <IconPlay size={13} /> Start
                  </button>
                )}

                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onOpenLogs({ label: selected.name, unit: selected.unit, user: true })}
                >
                  <IconScrollText size={13} /> Logs
                </button>

                {selected.running && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenContainerTerminal(selected.name)}
                  >
                    <IconTerminal size={13} /> Shell
                  </button>
                )}
              </div>

              {selected.hasStats && (
                <div className="mini-stats-grid">
                  <div className="mini-stat">
                    <span className="mini-stat-label">CPU Load</span>
                    <span className="mini-stat-value num">{(selected.cpu * 100).toFixed(1)}%</span>
                    <ProgressBar frac={Math.min(1, selected.cpu)} height={4} />
                  </div>
                  <div className="mini-stat">
                    <span className="mini-stat-label">Memory</span>
                    <span className="mini-stat-value num">{size(selected.mem)}</span>
                  </div>
                  <div className="mini-stat">
                    <span className="mini-stat-label">Processes</span>
                    <span className="mini-stat-value num">{selected.pids > 0 ? selected.pids : "—"}</span>
                  </div>
                </div>
              )}

              <div className="detail-section">
                <div className="detail-section-title">Container Image & Updates</div>
                <dl className="detail-list">
                  <div className="detail-row">
                    <dt>Image Reference</dt>
                    <dd>
                      <CopyCode value={selected.image} display={selected.shortImage} />
                    </dd>
                  </div>
                  {selected.imageDigest && (
                    <div className="detail-row">
                      <dt>OCI Digest</dt>
                      <dd>
                        <CopyCode value={selected.imageDigest} />
                      </dd>
                    </div>
                  )}
                  {selected.imageCreated && (
                    <div className="detail-row">
                      <dt>Image Built</dt>
                      <dd className="num">{ago(selected.imageCreated)}</dd>
                    </div>
                  )}
                  <div className="detail-row">
                    <dt>Update Policy</dt>
                    <dd style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span>
                        {selected.autoUpdate
                          ? `Auto-update (${selected.autoUpdate})`
                          : "Manual updates"}
                      </span>
                      {selected.pending === "pending" && <Badge level="info">Update available</Badge>}
                      {selected.pending === "false" && <Badge level="ok">Current</Badge>}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="detail-section">
                <div className="detail-section-title">Runtime & Networking</div>
                <dl className="detail-list">
                  <div className="detail-row">
                    <dt>Systemd Unit</dt>
                    <dd>
                      <CopyCode value={selected.unit} />
                    </dd>
                  </div>
                  <div className="detail-row">
                    <dt>Unit State</dt>
                    <dd>
                      <span>{selected.active}</span>
                      {selected.subState && <span className="dim"> ({selected.subState})</span>}
                      {selected.since && <span className="dim"> · since {ago(selected.since)}</span>}
                      {selected.restarts > 0 && (
                        <Badge level="warn" className="ml-6">
                          {selected.restarts}× restarted
                        </Badge>
                      )}
                    </dd>
                  </div>
                  <div className="detail-row">
                    <dt>Networks</dt>
                    <dd>
                      {selected.networks && selected.networks.length > 0 ? (
                        <div className="chip-list">
                          {selected.networks.map((n) => (
                            <Badge key={n}>{n}</Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="dim">Host / default</span>
                      )}
                    </dd>
                  </div>
                  {selected.ports && selected.ports.length > 0 && (
                    <div className="detail-row">
                      <dt>Published Ports</dt>
                      <dd>
                        <div className="chip-list">
                          {selected.ports.map((p) => (
                            <code key={p} className="inline-code mono">
                              {p}
                            </code>
                          ))}
                        </div>
                      </dd>
                    </div>
                  )}
                  {selected.app && (
                    <div className="detail-row">
                      <dt>Citrine App</dt>
                      <dd>
                        <span className="cell-main">{selected.app.name}</span>
                        {selected.app.containers.length > 1 && (
                          <span className="dim"> ({selected.app.containers.join(", ")})</span>
                        )}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              {(selected.canRollback || selected.app) && (
                <div className="detail-section danger-zone-bar">
                  {selected.canRollback && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() =>
                        setConfirm({
                          title: `Roll ${selected.name} back to :previous?`,
                          body: "Retags the previous image as :latest and restarts the container. Subsequent deploys or auto-updates will advance it again.",
                          confirmLabel: "Roll back",
                          danger: true,
                          run: async () => {
                            await apiPost("/api/containers/action", { name: selected.name, action: "rollback" });
                          },
                        })
                      }
                    >
                      Roll back image
                    </button>
                  )}
                  {selected.app && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => askRemoveApp(selected)}
                    >
                      <IconTrash size={13} /> Uninstall {selected.app.name}
                    </button>
                  )}
                </div>
              )}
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
    </div>
  );
}

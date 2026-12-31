import { useState } from "react";
import { apiPost } from "../api";
import { SystemDTO } from "../types";
import { ago, clock, spanSec, until } from "../format";
import {
  IconKey,
  IconPasskey,
  IconPower,
  IconRefresh,
  IconRotate,
  IconServer,
  IconShield,
} from "../components/Icons";
import { ConfirmModal, TypedConfirmModal, VersionsModal } from "../components/Modal";
import {
  Badge,
  Card,
  CopyCode,
  EmptyState,
  ErrorNotice,
  LoadingState,
  Spinner,
} from "../components/Widgets";

type SysConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

export function SystemTab({
  data,
  canManagePasskeys,
  passkeyCount,
  onOpenSecrets,
  onOpenPasskeys,
  onRunAction,
}: {
  data?: SystemDTO;
  canManagePasskeys: boolean;
  passkeyCount: number;
  onOpenSecrets: () => void;
  onOpenPasskeys: () => void;
  onRunAction: (fn: () => Promise<void>) => void;
}) {
  const [confirm, setConfirm] = useState<SysConfirm | null>(null);
  const [poweroffOpen, setPoweroffOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);

  if (!data) {
    return <LoadingState label="Reading operating system and deployment state…" />;
  }

  return (
    <div className="page-stack">
      {data.pendingUpdate && (
        <div className="release-banner">
          <div className="release-banner-left">
            <Badge level="info">Update Available</Badge>
            <span>
              Signed release <strong className="mono">{data.pendingUpdate}</strong> is available in the container registry.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              setConfirm({
                title: "Stage Citrine OS update?",
                body: `Pulls and stages ${data.pendingUpdate} for the next boot without interrupting running workloads.`,
                confirmLabel: "Stage update",
                run: async () => {
                  await apiPost("/api/system/update");
                },
              })
            }
          >
            Stage update now
          </button>
        </div>
      )}

      <div className="grid-2">
        <Card
          title="Citrine Operating System"
          sub="Immutable signed Fedora CoreOS image"
          icon={<IconServer size={18} />}
          actions={
            data.pinned ? (
              <Badge level="warn">Pinned to :{data.tag}</Badge>
            ) : (
              <Badge level="ok" dot>
                Tracking :latest
              </Badge>
            )
          }
          footer={
            <div className="card-foot-bar">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    onRunAction(async () => {
                      await apiPost("/api/system/check");
                    })
                  }
                >
                  <IconRefresh size={13} /> Check updates
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setVersionsOpen(true)}>
                  Switch / pin version…
                </button>
                {data.canRollback && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      setConfirm({
                        title: "Roll back to previous OS deployment?",
                        body: "Marks the previous ostree deployment as the default for the next boot. Reboot to activate it; pin a version if you want to prevent automatic upgrades.",
                        confirmLabel: "Stage rollback",
                        danger: true,
                        run: async () => {
                          await apiPost("/api/system/rollback");
                        },
                      })
                    }
                  >
                    Roll back
                  </button>
                )}
              </div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() =>
                  setConfirm({
                    title: "Pull and stage latest Citrine OS?",
                    body: `Stages the newest OS image in the background. Nothing restarts until reboot (scheduled window ${clock(data.nextRebootWindow)}, or reboot manually).`,
                    confirmLabel: "Stage update",
                    run: async () => {
                      await apiPost("/api/system/update");
                    },
                  })
                }
              >
                Update OS
              </button>
            </div>
          }
        >
          <dl className="detail-list">
            <div className="detail-row">
              <dt>Hostname</dt>
              <dd className="mono cell-main">{data.hostname || "—"}</dd>
            </div>
            <div className="detail-row">
              <dt>Booted Release</dt>
              <dd style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="mono cell-main">{data.version || "—"}</span>
                {data.commit && <code className="inline-code mono">{data.commit}</code>}
              </dd>
            </div>
            {data.image && (
              <div className="detail-row">
                <dt>OCI Base Image</dt>
                <dd>
                  <CopyCode value={data.image} />
                </dd>
              </div>
            )}
            <div className="detail-row">
              <dt>Linux Kernel</dt>
              <dd className="mono">
                {data.kernel || "—"}
                {data.uptimeSec > 0 && <span className="dim"> · up {spanSec(data.uptimeSec)}</span>}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Auto-Upgrade Check</dt>
              <dd className="num">
                {data.nextUpdateCheck ? (
                  <>
                    <span className="cell-main">{until(data.nextUpdateCheck)}</span>
                    <span className="dim"> ({clock(data.nextUpdateCheck)})</span>
                  </>
                ) : (
                  "—"
                )}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Staged Reboot Window</dt>
              <dd className="num">
                {data.nextRebootWindow ? (
                  <>
                    <span className="cell-main">{until(data.nextRebootWindow)}</span>
                    <span className="dim"> ({clock(data.nextRebootWindow)})</span>
                  </>
                ) : (
                  "—"
                )}
              </dd>
            </div>
          </dl>
        </Card>

        <Card
          title="Credentials, Provisioning & Power"
          sub="Host secrets vault, first-boot reconciliation, and hardware power"
          icon={<IconShield size={18} />}
        >
          <div className="maintenance-actions-list">
            <div className="maintenance-action-item">
              <div>
                <div className="cell-main">Secrets Vault</div>
                <div className="field-help">
                  Configure write-only tokens and passwords in <code>/etc/citrine/secrets.env</code> and restart dependent containers.
                </div>
              </div>
              <button type="button" className="btn btn-sm btn-accent-soft" onClick={onOpenSecrets}>
                <IconKey size={14} /> Manage secrets
              </button>
            </div>

            {canManagePasskeys && (
              <div className="maintenance-action-item">
                <div>
                  <div className="cell-main">
                    Passkeys
                    {passkeyCount > 0 && (
                      <Badge level="ok" className="ml-6">
                        {passkeyCount} registered
                      </Badge>
                    )}
                  </div>
                  <div className="field-help">
                    Sign in with Touch ID, Face ID, or a security key. Root actions still ask for your server password.
                  </div>
                </div>
                <button type="button" className="btn btn-sm" onClick={onOpenPasskeys}>
                  <IconPasskey size={14} /> Manage passkeys
                </button>
              </div>
            )}

            <div className="maintenance-action-item">
              <div>
                <div className="cell-main">Reconcile First-Boot Setup</div>
                <div className="field-help">
                  Re-applies tailnet auth, Samba password, GHCR credentials, Tailscale Serve, and starts workloads. Safe to re-run.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setConfirm({
                    title: "Re-run first-boot provisioning?",
                    body: "Rejoins the tailnet if needed, refreshes Samba and GHCR credentials, verifies Tailscale Serve, and starts site containers. Safe to repeat.",
                    confirmLabel: "Run first boot",
                    run: async () => {
                      await apiPost("/api/system/first-boot");
                    },
                  })
                }
              >
                <IconRotate size={13} /> Run first boot
              </button>
            </div>

            <div className="maintenance-action-item">
              <div>
                <div className="cell-main">
                  Reboot Server
                  {data.stagedName && (
                    <Badge level="info" className="ml-6">
                      Activates {data.stagedName}
                    </Badge>
                  )}
                </div>
                <div className="field-help">
                  Cleanly restarts {data.hostname || "the host"}. This console reconnects automatically once Tailscale comes back up.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => {
                  let body =
                    "Workloads will be unavailable for a minute or two while the machine reboots. This dashboard reconnects automatically when back online.";
                  if (data.stagedName) {
                    body = `Boots into staged OS image ${data.stagedName}. ${body}`;
                  }
                  setConfirm({
                    title: `Reboot ${data.hostname}?`,
                    body,
                    confirmLabel: "Reboot now",
                    danger: true,
                    run: async () => {
                      await apiPost("/api/system/reboot");
                    },
                  });
                }}
              >
                <IconRotate size={13} /> Reboot
              </button>
            </div>

            <div className="maintenance-action-item">
              <div>
                <div className="cell-main">Power Off Hardware</div>
                <div className="field-help">
                  Halts the operating system and powers down physical hardware. Requires physical access or WoL/IPMI to power back on.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => setPoweroffOpen(true)}
              >
                <IconPower size={13} /> Power off…
              </button>
            </div>
          </div>
        </Card>
      </div>

      <Card
        title="ostree Deployment Pipeline"
        sub="Atomic bootable filesystem deployments managed by rpm-ostree"
        icon={<IconServer size={18} />}
        actions={
          data.ostreeBusy ? (
            <Badge level="info">
              <Spinner size={11} /> rpm-ostree transaction active
            </Badge>
          ) : undefined
        }
        flush
      >
        {data.ostreeError ? (
          <div style={{ padding: 18 }}>
            <ErrorNotice message={data.ostreeError} />
          </div>
        ) : data.ostreeLoading ? (
          <div style={{ padding: 20 }}>
            <LoadingState label="Querying rpm-ostree deployments…" />
          </div>
        ) : !data.deployments || data.deployments.length === 0 ? (
          <EmptyState title="No ostree deployments reported" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Slot</th>
                  <th>Release Version</th>
                  <th>Build Age</th>
                  <th>Channel Tag</th>
                  <th>Image Digest</th>
                </tr>
              </thead>
              <tbody>
                {data.deployments.map((d, i) => (
                  <tr key={i}>
                    <td>
                      {d.role ? (
                        <Badge level={d.level} dot={d.booted || d.staged}>
                          {d.role}
                        </Badge>
                      ) : (
                        <span className="dim">retained</span>
                      )}
                    </td>
                    <td>
                      <span className="mono cell-main">{d.name}</span>
                      {d.staged && data.nextRebootWindow && (
                        <span className="lv-info num" style={{ marginLeft: 8, fontSize: 12 }}>
                          Reboots {clock(data.nextRebootWindow)}
                        </span>
                      )}
                    </td>
                    <td className="num cell-muted nowrap">{ago(d.timestamp)}</td>
                    <td>
                      <code className="inline-code mono">:{d.tag || "—"}</code>
                    </td>
                    <td>{d.digest ? <CopyCode value={d.digest} /> : <span className="dim">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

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

      {poweroffOpen && (
        <TypedConfirmModal
          title={`Power off ${data.hostname}?`}
          body="Powers down the physical machine completely. Remote access cannot turn it back on without physical power button access or out-of-band hardware control."
          word="off"
          confirmLabel="Power off host"
          onClose={() => setPoweroffOpen(false)}
          onConfirm={(typed) => {
            setPoweroffOpen(false);
            onRunAction(async () => {
              await apiPost("/api/system/poweroff", { confirm: typed });
            });
          }}
        />
      )}

      {versionsOpen && (
        <VersionsModal
          onClose={() => setVersionsOpen(false)}
          onPick={(tag) => {
            setVersionsOpen(false);
            let body = `Stages Citrine OS ${tag} for the next boot.`;
            if (tag !== "latest") {
              body += " Automatic upgrades remain paused while pinned until you switch back to latest.";
            }
            setConfirm({
              title: `Rebase OS onto ${tag}?`,
              body,
              confirmLabel: "Stage rebase",
              danger: tag !== "latest",
              run: async () => {
                await apiPost("/api/system/rebase", { tag });
              },
            });
          }}
        />
      )}
    </div>
  );
}

import { useState } from "react";
import { apiPost } from "../api";
import { SystemDTO } from "../types";
import { ago, clock, spanSec } from "../format";
import { IconKey } from "../components/Icons";
import { ConfirmModal, SecretsModal, TypedConfirmModal, VersionsModal } from "../components/Modal";
import { Badge, Card, Dot, ErrorNotice, LoadingState, Spinner } from "../components/Widgets";

type SysConfirm = {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
};

export function SystemTab({
  data,
  authenticated,
  onRequireAuth,
  onRunAction,
}: {
  data?: SystemDTO;
  authenticated: boolean;
  onRequireAuth: () => void;
  onRunAction: (fn: () => Promise<void>) => void;
}) {
  const [confirm, setConfirm] = useState<SysConfirm | null>(null);
  const [poweroffOpen, setPoweroffOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [secretsOpen, setSecretsOpen] = useState(false);

  if (!data) {
    return <LoadingState label="Reading system info…" />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Card
        title="Citrine"
        sub={data.version || undefined}
        actions={
          <>
            <button type="button" className="btn btn-sm btn-accent-soft" onClick={() => setSecretsOpen(true)}>
              <IconKey /> Secrets
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onRunAction(async () => {
                  await apiPost("/api/system/check");
                })
              }
            >
              Check
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                setConfirm({
                  title: "Update Citrine now?",
                  body: `Pulls the newest image and stages it. Nothing changes until a reboot — the reboot window takes it on ${clock(data.nextRebootWindow)}, or Reboot does it now.`,
                  confirmLabel: "Update",
                  run: async () => {
                    await apiPost("/api/system/update");
                  },
                })
              }
            >
              Update
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setVersionsOpen(true)}>
              Version
            </button>
            {data.canRollback && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() =>
                  setConfirm({
                    title: "Roll back to the previous deployment?",
                    body: "Makes the previous Citrine the default for the next boot. Reboot to use it — and the next update moves forward again unless you pin a version.",
                    confirmLabel: "Roll back",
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
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setConfirm({
                  title: "Run first boot again?",
                  body: "Rejoins the tailnet, rewrites the share password, the registry login and tailscale serve, and starts the containers. Safe to repeat; it's how to finish after setting TS_AUTHKEY by hand.",
                  confirmLabel: "Run it",
                  run: async () => {
                    await apiPost("/api/system/first-boot");
                  },
                })
              }
            >
              First boot
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => {
                let body = "The site is down until the machine is back, usually a minute or two. The dashboard reconnects once it's up.";
                if (data.stagedName) {
                  body = `Boots into ${data.stagedName}. ${body}`;
                }
                setConfirm({
                  title: `Reboot ${data.hostname}?`,
                  body,
                  confirmLabel: "Reboot",
                  danger: true,
                  run: async () => {
                    await apiPost("/api/system/reboot");
                  },
                });
              }}
            >
              Reboot
            </button>
            <button type="button" className="btn btn-sm btn-danger" onClick={() => setPoweroffOpen(true)}>
              Power off
            </button>
          </>
        }
      >
        <div className="kv-grid">
          <span className="kv-k">hostname</span>
          <span className="kv-v mono cell-main">{data.hostname || "—"}</span>

          <span className="kv-k">version</span>
          <span className="kv-v mono">
            <span className="cell-main">{data.version || "—"}</span>
            {data.commit && <span className="dim"> · commit {data.commit}</span>}
          </span>

          {data.image && (
            <>
              <span className="kv-k">image</span>
              <span className="kv-v mono">
                {data.image}
                {data.pinned ? (
                  <span className="lv-warn"> — pinned, nothing updates</span>
                ) : (
                  <span className="dim"> — follows every build</span>
                )}
              </span>
            </>
          )}

          <span className="kv-k">kernel</span>
          <span className="kv-v mono">
            {data.kernel || "—"}
            {data.uptimeSec > 0 && <span className="dim"> · up {spanSec(data.uptimeSec)}</span>}
          </span>

          <span className="kv-k">updates</span>
          <span className="kv-v">
            Checks <span className="accent mono">{clock(data.nextUpdateCheck)}</span>
            <span className="dim">, reboots as soon as one stages. Reboot window </span>
            <span className="accent mono">{clock(data.nextRebootWindow)}</span>
            <span className="dim"> for anything staged by hand.</span>
          </span>
        </div>
      </Card>

      {data.pendingUpdate && (
        <div className="notice-box info" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <span>
            ↑ <strong>{data.pendingUpdate}</strong> is waiting in the registry
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() =>
              setConfirm({
                title: "Update Citrine now?",
                body: `Stages ${data.pendingUpdate} for the next boot.`,
                confirmLabel: "Update",
                run: async () => {
                  await apiPost("/api/system/update");
                },
              })
            }
          >
            Stage update
          </button>
        </div>
      )}

      <Card
        title="Deployments"
        actions={
          data.ostreeBusy ? (
            <Badge level="info">
              <Spinner /> rpm-ostree working
            </Badge>
          ) : undefined
        }
        flush
      >
        {data.ostreeError ? (
          <div style={{ padding: 14 }}>
            <ErrorNotice message={data.ostreeError} />
          </div>
        ) : data.ostreeLoading ? (
          <div style={{ padding: 14 }}>
            <LoadingState label="Asking rpm-ostree…" />
          </div>
        ) : !data.deployments || data.deployments.length === 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            No deployments reported
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Version</th>
                  <th>Built</th>
                  <th>Image</th>
                </tr>
              </thead>
              <tbody>
                {data.deployments.map((d, i) => (
                  <tr key={i}>
                    <td>
                      {d.role ? (
                        <span className={`cell-state lv-${d.level}`}>
                          <Dot level={d.level} />
                          {d.role}
                        </span>
                      ) : (
                        <span className="dim">—</span>
                      )}
                    </td>
                    <td className="mono cell-main">{d.name}</td>
                    <td className="mono cell-muted">{ago(d.timestamp)}</td>
                    <td className="mono">
                      <span className="cell-muted">:{d.tag || "—"}</span>
                      {d.digest && <span className="cell-dim"> {d.digest}</span>}
                      {d.staged && (
                        <span className="lv-info"> → reboots {clock(data.nextRebootWindow)}</span>
                      )}
                    </td>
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
          body="Nothing here can turn it back on — someone has to press the button. The site is down until then."
          word="off"
          confirmLabel="Power off"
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
            let body = `Stages ${tag} for the next boot.`;
            if (tag !== "latest") {
              body += " The machine stays on it until you choose latest again.";
            }
            setConfirm({
              title: `Rebase onto ${tag}?`,
              body,
              confirmLabel: "Rebase",
              danger: tag !== "latest",
              run: async () => {
                await apiPost("/api/system/rebase", { tag });
              },
            });
          }}
        />
      )}

      {secretsOpen && (
        <SecretsModal
          authenticated={authenticated}
          onRequireAuth={onRequireAuth}
          onRunAction={onRunAction}
          onClose={() => setSecretsOpen(false)}
        />
      )}
    </div>
  );
}

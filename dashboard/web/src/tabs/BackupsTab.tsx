import { useState } from "react";
import { apiPost } from "../api";
import { BackupsDTO, LogSourceDTO } from "../types";
import { ago, clock, commas, plural, size, stamp } from "../format";
import { IconScrollText } from "../components/Icons";
import { ConfirmModal, ModalFrame, TypedConfirmModal } from "../components/Modal";
import { Badge, Card, Dot, ErrorNotice, LoadingState, Spinner } from "../components/Widgets";

export function BackupsTab({
  data,
  onRunAction,
  onOpenLogs,
}: {
  data?: BackupsDTO;
  onRunAction: (fn: () => Promise<void>) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
}) {
  const [confirmBackup, setConfirmBackup] = useState(false);
  const [chooseSource, setChooseSource] = useState(false);
  const [restoreSource, setRestoreSource] = useState<"r2" | "drive" | null>(null);

  if (!data) {
    return <LoadingState label="Reading backups…" />;
  }

  const startRestoreFlow = () => {
    if (data.driveMounted) {
      setChooseSource(true);
    } else {
      setRestoreSource("r2");
    }
  };

  const restoreBody = (src: "r2" | "drive") => {
    let newest = "the newest database dumps";
    if (src === "r2" && data.newestDb) {
      newest = `the dumps from ${stamp(data.newestDb)} (${ago(data.newestDb)})`;
    }
    return `Stops what reads them, replays ${newest} over the live databases, and starts them again. Everything since those dumps is lost.`;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className="btn"
            onClick={() => onOpenLogs({ label: "citrine-backup", unit: "citrine-backup.service", user: false })}
          >
            <IconScrollText /> Backup logs
          </button>
        </div>
        <div className="toolbar-group">
          <button type="button" className="btn btn-primary" onClick={() => setConfirmBackup(true)}>
            Back up now
          </button>
          <button type="button" className="btn btn-danger" onClick={startRestoreFlow}>
            Restore databases
          </button>
        </div>
      </div>

      <div className="grid-2">
        <Card title="R2" sub="nightly">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 500 }}>
            {data.r2Running ? <Spinner /> : <Dot level={data.r2Level} />}
            <span className={`lv-${data.r2Level}`}>{data.r2State}</span>
          </div>
          <div className="kv-grid">
            {data.r2Next && (
              <>
                <span className="kv-k">next</span>
                <span className="kv-v mono accent">{clock(data.r2Next)}</span>
              </>
            )}
            {data.snapshotsOk && (
              <>
                <span className="kv-k">holds</span>
                <span className="kv-v">{plural(data.snapshots?.length ?? 0, "snapshot", "snapshots")}</span>
              </>
            )}
            {data.newestDb && (
              <>
                <span className="kv-k">database</span>
                <span className="kv-v">{ago(data.newestDb)}</span>
              </>
            )}
            {data.newestFiles && (
              <>
                <span className="kv-k">files</span>
                <span className="kv-v">{ago(data.newestFiles)}</span>
              </>
            )}
          </div>
          {data.snapshotsError && <div className="dim" style={{ fontSize: 12.5 }}>{data.snapshotsError}</div>}
          {data.snapshotsLoading && !data.snapshotsError && <LoadingState label="Asking R2…" />}
        </Card>

        <Card title="Drive" sub="when plugged in">
          {data.driveLoading ? (
            <LoadingState label="Checking drive…" />
          ) : data.driveMounted ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Spinner />
              <span className="lv-info">backing up now</span>
              {data.driveSource && <span className="dim mono">· {data.driveSource}</span>}
            </div>
          ) : !data.driveLast ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Dot level="warn" />
              <span className="muted">Never backed up to a drive</span>
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Dot level={data.driveLevel} />
              <span className="muted">
                Backed up <span className="soft">{ago(data.driveLast)}</span>
              </span>
            </div>
          )}

          <div style={{ fontSize: 12.5 }}>
            {data.drivePluggedAs && !data.driveMounted ? (
              <span className="lv-info">Plugged in as <code className="mono">{data.drivePluggedAs}</code></span>
            ) : !data.drivePluggedAs ? (
              <span className="dim">Not plugged in</span>
            ) : null}
          </div>

          <div className="dim" style={{ fontSize: 12.5 }}>
            Any disk labelled <code className="mono soft">{data.backupLabel}</code> backs itself up when it's plugged in, then unmounts.
          </div>
        </Card>
      </div>

      <Card title="R2 snapshots" flush>
        {data.snapshotsError ? (
          <div style={{ padding: 14 }}>
            <ErrorNotice message={data.snapshotsError} />
          </div>
        ) : data.snapshotsLoading ? (
          <div style={{ padding: 14 }}>
            <LoadingState label="Listing snapshots — R2 is a few hundred milliseconds away per request…" />
          </div>
        ) : !data.snapshots || data.snapshots.length === 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            No snapshots found
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Tags</th>
                  <th>ID</th>
                  <th className="right">Added</th>
                  <th className="right">Files</th>
                  <th className="right">Size</th>
                  <th className="right">Age</th>
                </tr>
              </thead>
              <tbody>
                {data.snapshots.map((sn) => (
                  <tr key={sn.id}>
                    <td className="mono cell-main">{stamp(sn.time)}</td>
                    <td>
                      <div style={{ display: "flex", gap: 4 }}>
                        {(sn.tags ?? []).map((t) => (
                          <Badge key={t} level="accent">{t}</Badge>
                        ))}
                      </div>
                    </td>
                    <td className="mono cell-dim">{sn.shortId}</td>
                    <td className="right mono cell-muted">{sn.added !== undefined ? size(sn.added) : "—"}</td>
                    <td className="right mono cell-muted">{sn.files !== undefined ? commas(sn.files) : "—"}</td>
                    <td className="right mono cell-muted">{sn.size !== undefined ? size(sn.size) : "—"}</td>
                    <td className="right cell-dim">{ago(sn.time)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {confirmBackup && (
        <ConfirmModal
          title="Back up to R2 now?"
          body="Dumps the databases and sends them and the rest of the nightly set to R2. The nightly run still happens."
          confirmLabel="Back up"
          onClose={() => setConfirmBackup(false)}
          onConfirm={() => {
            setConfirmBackup(false);
            onRunAction(async () => {
              await apiPost("/api/backups/run");
            });
          }}
        />
      )}

      {chooseSource && (
        <ModalFrame
          title="Restore from where?"
          onClose={() => setChooseSource(false)}
          footer={
            <button type="button" className="btn" onClick={() => setChooseSource(false)}>
              Cancel
            </button>
          }
        >
          <div className="field-help">The drive's repository is readable while it's mounted.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button
              type="button"
              className="btn"
              style={{ justifyContent: "flex-start", padding: "10px 12px" }}
              onClick={() => {
                setChooseSource(false);
                setRestoreSource("r2");
              }}
            >
              R2 — the nightly backup
            </button>
            <button
              type="button"
              className="btn"
              style={{ justifyContent: "flex-start", padding: "10px 12px" }}
              onClick={() => {
                setChooseSource(false);
                setRestoreSource("drive");
              }}
            >
              The drive — {data.driveMount}
            </button>
          </div>
        </ModalFrame>
      )}

      {restoreSource && (
        <TypedConfirmModal
          title="Replace the databases?"
          body={restoreBody(restoreSource)}
          word="restore"
          confirmLabel="Restore databases"
          onClose={() => setRestoreSource(null)}
          onConfirm={(typed) => {
            const src = restoreSource;
            setRestoreSource(null);
            onRunAction(async () => {
              await apiPost("/api/backups/restore", { source: src, confirm: typed });
            });
          }}
        />
      )}
    </div>
  );
}

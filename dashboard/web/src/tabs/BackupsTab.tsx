import { useMemo, useState } from "react";
import { apiPost } from "../api";
import { BackupsDTO, LogSourceDTO } from "../types";
import { ago, clock, commas, plural, size, stamp, until } from "../format";
import {
  IconCloudUpload,
  IconDatabase,
  IconRotate,
  IconScrollText,
  IconUsb,
} from "../components/Icons";
import { ConfirmModal, ModalFrame, TypedConfirmModal } from "../components/Modal";
import {
  Badge,
  Card,
  CopyCode,
  EmptyState,
  ErrorNotice,
  LoadingState,
  SearchInput,
  Spinner,
} from "../components/Widgets";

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
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [search, setSearch] = useState("");

  const snapshots = data?.snapshots ?? [];

  const availableTags = useMemo(() => {
    const s = new Set<string>();
    for (const sn of snapshots) {
      for (const t of sn.tags ?? []) s.add(t);
    }
    return Array.from(s).sort();
  }, [snapshots]);

  const filteredSnapshots = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snapshots.filter((sn) => {
      if (tagFilter !== "all" && !(sn.tags ?? []).includes(tagFilter)) return false;
      if (!q) return true;
      const hay = `${sn.shortId} ${sn.id} ${(sn.tags ?? []).join(" ")} ${stamp(sn.time)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [snapshots, tagFilter, search]);

  if (!data) {
    return <LoadingState label="Reading backup repositories and snapshot history…" />;
  }

  const startRestoreFlow = () => {
    if (data.driveMounted) {
      setChooseSource(true);
    } else {
      setRestoreSource("r2");
    }
  };

  const restoreBody = (src: "r2" | "drive") => {
    let newest = "the latest database dumps";
    if (src === "r2" && data.newestDb) {
      newest = `the database dumps from ${stamp(data.newestDb)} (${ago(data.newestDb)})`;
    }
    return `Stops dependent workloads, replays ${newest} over the live databases, and restarts them. Any database writes made since those dumps will be permanently overwritten.`;
  };

  return (
    <div className="page-stack">
      <div className="grid-2">
        <Card
          title="Cloudflare R2 Repository"
          sub="Encrypted nightly off-site restic backups"
          icon={<IconCloudUpload size={18} />}
          actions={
            <Badge level={data.r2Level} dot={!data.r2Running}>
              {data.r2Running && <Spinner size={11} />}
              {data.r2State}
            </Badge>
          }
          footer={
            <div className="card-foot-bar">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  onOpenLogs({ label: "citrine-backup", unit: "citrine-backup.service", user: false })
                }
              >
                <IconScrollText size={13} /> Backup logs
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={data.r2Running}
                onClick={() => setConfirmBackup(true)}
              >
                <IconCloudUpload size={14} /> Back up to R2 now
              </button>
            </div>
          }
        >
          <div className="repo-stats-grid">
            <div className="mini-stat">
              <span className="mini-stat-label">Next Nightly Run</span>
              <span className="mini-stat-value num">
                {data.r2Next ? until(data.r2Next) : "—"}
              </span>
              {data.r2Next && <span className="field-help num">{clock(data.r2Next)}</span>}
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Stored Snapshots</span>
              <span className="mini-stat-value num">
                {data.snapshotsOk ? commas(snapshots.length) : "—"}
              </span>
              <span className="field-help">Retained by tag policy</span>
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Latest DB Dump</span>
              <span className="mini-stat-value num">
                {data.newestDb ? ago(data.newestDb) : "—"}
              </span>
              {data.newestDb && <span className="field-help num">{stamp(data.newestDb)}</span>}
            </div>
            <div className="mini-stat">
              <span className="mini-stat-label">Latest Pool Files</span>
              <span className="mini-stat-value num">
                {data.newestFiles ? ago(data.newestFiles) : "—"}
              </span>
              {data.newestFiles && <span className="field-help num">{stamp(data.newestFiles)}</span>}
            </div>
          </div>
        </Card>

        <Card
          title="Physical USB Backup Drive"
          sub="Automatic air-gapped backup on hot-plug"
          icon={<IconUsb size={18} />}
          actions={
            data.driveLoading ? (
              <Badge>
                <Spinner size={11} /> Checking
              </Badge>
            ) : data.driveMounted ? (
              <Badge level="info">
                <Spinner size={11} /> Backing up now
              </Badge>
            ) : data.drivePluggedAs ? (
              <Badge level="info" dot>
                Connected ({data.drivePluggedAs})
              </Badge>
            ) : (
              <Badge level={data.driveLast ? data.driveLevel : "warn"} dot>
                {data.driveLast ? "Standby (unplugged)" : "Never run"}
              </Badge>
            )
          }
          footer={
            <div className="card-foot-bar">
              <span className="field-help">Disaster recovery replays SQL dumps into live databases</span>
              <button type="button" className="btn btn-sm btn-danger" onClick={startRestoreFlow}>
                <IconRotate size={13} /> Restore databases…
              </button>
            </div>
          }
        >
          <dl className="detail-list">
            <div className="detail-row">
              <dt>Last Drive Backup</dt>
              <dd className="num">
                {data.driveMounted ? (
                  <span className="lv-info">
                    Active right now{data.driveSource ? ` (${data.driveSource})` : ""}
                  </span>
                ) : data.driveLast ? (
                  <span>
                    <strong className="cell-main">{ago(data.driveLast)}</strong>
                    <span className="dim"> · {stamp(data.driveLast)}</span>
                  </span>
                ) : (
                  <span className="lv-warn">Never backed up to a physical drive</span>
                )}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Hardware Status</dt>
              <dd>
                {data.drivePluggedAs ? (
                  <span>
                    Plugged in as <code className="inline-code mono">{data.drivePluggedAs}</code>
                  </span>
                ) : (
                  <span className="muted">No backup drive currently attached</span>
                )}
              </dd>
            </div>
            <div className="detail-row">
              <dt>Auto-Trigger Label</dt>
              <dd>
                <CopyCode value={data.backupLabel} />
              </dd>
            </div>
          </dl>
          <div className="field-help" style={{ marginTop: 4 }}>
            Any USB filesystem labelled <code className="inline-code">{data.backupLabel}</code> automatically mounts, runs an encrypted restic backup, and unmounts safely when finished.
          </div>
        </Card>
      </div>

      <Card
        title="R2 Snapshot Explorer"
        sub={
          data.snapshotsOk
            ? `${plural(filteredSnapshots.length, "snapshot", "snapshots")} shown`
            : "Off-site restic recovery points"
        }
        icon={<IconDatabase size={18} />}
        actions={
          data.snapshotsOk && snapshots.length > 0 ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {availableTags.length > 1 && (
                <div className="segmented">
                  <button
                    type="button"
                    className={`seg-btn${tagFilter === "all" ? " active" : ""}`}
                    onClick={() => setTagFilter("all")}
                  >
                    All
                  </button>
                  {availableTags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`seg-btn${tagFilter === t ? " active" : ""}`}
                      onClick={() => setTagFilter(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              )}
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder="Filter snapshots…"
              />
            </div>
          ) : undefined
        }
        flush
      >
        {data.snapshotsError ? (
          <div style={{ padding: 18 }}>
            <ErrorNotice message={data.snapshotsError} />
          </div>
        ) : data.snapshotsLoading ? (
          <div style={{ padding: 20 }}>
            <LoadingState label="Querying R2 snapshot index…" />
          </div>
        ) : snapshots.length === 0 ? (
          <EmptyState
            icon={<IconCloudUpload size={26} />}
            title="No snapshots in R2 yet"
            description="Run an on-demand backup or wait for the scheduled nightly backup window."
          />
        ) : filteredSnapshots.length === 0 ? (
          <EmptyState
            title="No snapshots match filter"
            action={
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setTagFilter("all");
                  setSearch("");
                }}
              >
                Clear filters
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Age</th>
                  <th>Dataset Tags</th>
                  <th>Snapshot ID</th>
                  <th className="right">Data Added</th>
                  <th className="right">Files</th>
                  <th className="right">Total Size</th>
                </tr>
              </thead>
              <tbody>
                {filteredSnapshots.map((sn) => (
                  <tr key={sn.id}>
                    <td className="num cell-main nowrap">{stamp(sn.time)}</td>
                    <td className="num cell-muted nowrap">{ago(sn.time)}</td>
                    <td>
                      <div className="chip-list">
                        {(sn.tags ?? []).map((t) => (
                          <Badge key={t} level={t === "db" ? "info" : "accent"}>
                            {t}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td>
                      <CopyCode value={sn.id} display={sn.shortId} />
                    </td>
                    <td className="right num cell-muted">
                      {sn.added !== undefined ? size(sn.added) : "—"}
                    </td>
                    <td className="right num cell-muted">
                      {sn.files !== undefined ? commas(sn.files) : "—"}
                    </td>
                    <td className="right num cell-main">
                      {sn.size !== undefined ? size(sn.size) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {confirmBackup && (
        <ConfirmModal
          title="Trigger off-site backup to Cloudflare R2?"
          body="Creates fresh database dumps and uploads them alongside configured pool paths to R2. The scheduled nightly run remains active."
          confirmLabel="Start backup"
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
          title="Select Recovery Source"
          subtitle="Both Cloudflare R2 and the mounted USB backup drive are available"
          onClose={() => setChooseSource(false)}
          footer={
            <button type="button" className="btn" onClick={() => setChooseSource(false)}>
              Cancel
            </button>
          }
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <button
              type="button"
              className="source-choice-btn"
              onClick={() => {
                setChooseSource(false);
                setRestoreSource("r2");
              }}
            >
              <IconCloudUpload size={18} className="accent" />
              <div>
                <div className="cell-main">Cloudflare R2 Repository</div>
                <div className="field-help">Off-site encrypted nightly snapshot repository</div>
              </div>
            </button>
            <button
              type="button"
              className="source-choice-btn"
              onClick={() => {
                setChooseSource(false);
                setRestoreSource("drive");
              }}
            >
              <IconUsb size={18} className="lv-info" />
              <div>
                <div className="cell-main">Mounted USB Backup Drive</div>
                <div className="field-help">Local restic repository at {data.driveMount}</div>
              </div>
            </button>
          </div>
        </ModalFrame>
      )}

      {restoreSource && (
        <TypedConfirmModal
          title="Overwrite live databases from backup?"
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

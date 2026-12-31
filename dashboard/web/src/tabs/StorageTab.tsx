import { useState } from "react";
import { apiPost } from "../api";
import { DiskDTO, StorageDTO } from "../types";
import { ago, clock, commas, pct, plural, share, size, sizeOr, spanSec, until } from "../format";
import {
  IconAlertTriangle,
  IconCheckCircle,
  IconDatabase,
  IconHardDrive,
  IconRefresh,
  IconShield,
  IconUsb,
} from "../components/Icons";
import { ConfirmModal, TypedConfirmModal } from "../components/Modal";
import {
  Badge,
  Card,
  CopyCode,
  EmptyState,
  ErrorNotice,
  LoadingState,
  ProgressBar,
  RingGauge,
  Spinner,
} from "../components/Widgets";

export function StorageTab({
  data,
  onRunAction,
}: {
  data?: StorageDTO;
  onRunAction: (fn: () => Promise<void>) => void;
}) {
  const [confirmKind, setConfirmKind] = useState<"scrub" | "heal" | null>(null);
  const [adoptDisk, setAdoptDisk] = useState<DiskDTO | null>(null);

  if (!data) {
    return <LoadingState label="Inspecting storage pool and block devices…" />;
  }

  const hasAdoptable = (data.disks ?? []).some((d) => d.adoptable);

  const renderSmart = (d: DiskDTO) => {
    const sm = d.smart;
    if (sm.loading) {
      return (
        <span className="inline-status dim">
          <Spinner size={12} /> Querying SMART…
        </span>
      );
    }
    if (sm.error && !sm.known) {
      return (
        <span className="dim" title={sm.error}>
          {sm.error}
        </span>
      );
    }
    if (!sm.known) {
      return <span className="dim">SMART unavailable</span>;
    }
    const lv = sm.ok ? "ok" : "bad";
    return (
      <div className="smart-badges">
        <Badge level={lv} dot>
          {sm.ok ? "Healthy" : "Failing"}
        </Badge>
        {sm.temp > 0 && (
          <Badge level={sm.temp >= 60 ? "bad" : sm.temp >= 50 ? "warn" : "none"}>
            {sm.temp}°C
          </Badge>
        )}
        {sm.wear > 0 ? (
          <span className="num cell-muted">{sm.wear}% wear</span>
        ) : sm.hours > 0 ? (
          <span className="num cell-muted">{spanSec(sm.hours * 3600)} on</span>
        ) : null}
        {sm.realloc > 0 && <Badge level="warn">{sm.realloc} realloc</Badge>}
      </div>
    );
  };

  const adoptBody = (d: DiskDTO) => {
    const desc = [size(d.size), d.model].filter(Boolean).join(" · ");
    let body = `All existing data on ${d.name} (${desc}) will be permanently erased. The disk will join ${data.poolLabel} and rebalance into RAID1 in the background.`;
    if (d.role !== "blank") {
      if (d.info && d.info.length > 0) {
        body = `Disk is not blank (${d.info.join(", ")}). ${body}`;
      } else {
        body = `Disk contains existing partitions. ${body}`;
      }
    }
    return body;
  };

  return (
    <div className="page-stack">
      {data.poolLoading ? (
        <Card title="Btrfs Data Pool">
          <LoadingState label="Inspecting Btrfs pool…" />
        </Card>
      ) : data.poolError ? (
        <Card title="Btrfs Data Pool">
          <ErrorNotice message={data.poolError} />
        </Card>
      ) : !data.mounted ? (
        <Card title="Btrfs Data Pool" sub={data.poolLabel}>
          <div className="notice-box bad">
            <IconAlertTriangle size={18} className="notice-icon" />
            <div>
              <strong>No pool is mounted at {data.point}.</strong> Workloads that store state on the pool remain paused until the pool is online.
            </div>
          </div>
        </Card>
      ) : (
        <div className="grid-2">
          <Card
            title="Btrfs Data Pool"
            sub={data.poolLabel || "Primary redundant volume"}
            icon={<IconDatabase size={18} />}
            actions={
              <Badge level={data.healthLevel} dot>
                {data.healthText}
              </Badge>
            }
          >
            <div className="pool-hero">
              <RingGauge
                frac={data.frac}
                size={104}
                strokeWidth={9}
                sublabel="used"
              />
              <div className="pool-stats">
                <div className="pool-stat-grid">
                  <div>
                    <span className="mini-stat-label">Used Space</span>
                    <div className="pool-stat-val num">{size(data.used)}</div>
                  </div>
                  <div>
                    <span className="mini-stat-label">Available</span>
                    <div className="pool-stat-val num">{size(data.free)}</div>
                  </div>
                  <div>
                    <span className="mini-stat-label">Total Capacity</span>
                    <div className="pool-stat-val num">{size(data.size)}</div>
                  </div>
                </div>
                <div className="pool-meta-row">
                  <CopyCode value={data.point} />
                  {(data.alloc ?? []).map((a) => (
                    <Badge key={`${a.kind}-${a.profile}`} level={a.profile.toLowerCase() === "raid1" ? "ok" : "warn"}>
                      {a.profile.toUpperCase()} {a.kind}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>

            {data.devices && data.devices.length > 0 && (
              <div className="pool-devices">
                <div className="detail-section-title">
                  Pool Member Devices ({plural(data.devices.length, "device", "devices")})
                </div>
                <div className="device-list">
                  {data.devices.map((dev) => {
                    const devFrac = share(dev.used, dev.size);
                    return (
                      <div key={dev.devid} className={`device-card${dev.missing ? " missing" : ""}`}>
                        <div className="device-card-top">
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <IconHardDrive size={15} className={dev.missing ? "lv-bad" : "muted"} />
                            <code className="mono cell-main">{dev.path}</code>
                            {dev.missing && <Badge level="bad">Missing</Badge>}
                          </div>
                          <div>
                            {dev.errors === 0 ? (
                              <span className="inline-status lv-ok" style={{ fontSize: 12 }}>
                                <IconCheckCircle size={13} /> 0 errors
                              </span>
                            ) : (
                              <Badge level="bad">{commas(dev.errors)} I/O errors</Badge>
                            )}
                          </div>
                        </div>
                        {dev.size > 0 && (
                          <>
                            <ProgressBar frac={devFrac} height={5} />
                            <div className="device-card-meta num">
                              <span>{sizeOr(dev.used)} allocated</span>
                              <span>{sizeOr(dev.size)} capacity</span>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {!data.detailed && data.detailError && (
              <div className="field-help">Per-device allocation requires root: {data.detailError}</div>
            )}
          </Card>

          <Card
            title="Integrity & Self-Healing"
            sub="Bitrot verification and RAID1 mirror recovery"
            icon={<IconShield size={18} />}
          >
            <div className="scrub-panel">
              {data.scrub.active ? (
                <div className="scrub-active-box">
                  <div className="scrub-active-head">
                    <Badge level="info">
                      <Spinner size={11} /> Scrub in progress
                    </Badge>
                    <span className="num cell-main">{pct(data.scrub.progress)}</span>
                  </div>
                  <ProgressBar frac={data.scrub.progress} tone="info" height={9} />
                  <div className="field-help num">
                    {data.scrub.left ? `${data.scrub.left} remaining` : "Verifying block checksums across mirrors…"}
                  </div>
                </div>
              ) : (
                <dl className="detail-list">
                  <div className="detail-row">
                    <dt>Last Scrub</dt>
                    <dd>
                      {data.scrub.status ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <Badge level={data.scrub.level} dot>
                            {data.scrub.status}
                          </Badge>
                          {data.scrub.started && <span className="num muted">{ago(data.scrub.started)}</span>}
                        </div>
                      ) : data.scrub.lastText ? (
                        <Badge level={data.scrub.level} dot>
                          {data.scrub.lastText}
                        </Badge>
                      ) : (
                        <span className="dim">{data.scrub.error || "Not yet recorded"}</span>
                      )}
                    </dd>
                  </div>

                  {data.scrub.errors && (
                    <div className="detail-row">
                      <dt>Checksum Result</dt>
                      <dd className={`lv-${data.scrub.level}`}>{data.scrub.errors}</dd>
                    </div>
                  )}

                  {data.scrub.next && (
                    <div className="detail-row">
                      <dt>Next Scheduled</dt>
                      <dd className="num">
                        <span className="cell-main">{until(data.scrub.next)}</span>
                        <span className="dim"> · {clock(data.scrub.next)}</span>
                      </dd>
                    </div>
                  )}
                </dl>
              )}

              <div className="maintenance-actions-list">
                <div className="maintenance-action-item">
                  <div>
                    <div className="cell-main">Verify Checksums (Scrub)</div>
                    <div className="field-help">
                      Reads every data and metadata block at idle I/O priority and heals mismatches from RAID1 mirrors.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={data.scrub.active}
                    onClick={() => setConfirmKind("scrub")}
                  >
                    <IconRefresh size={13} /> Scrub now
                  </button>
                </div>

                <div className="maintenance-action-item">
                  <div>
                    <div className="cell-main">Heal & Rebalance RAID1</div>
                    <div className="field-help">
                      Re-adds missing internal storage if present, drops absent devices, and converts unmirrored chunks back to RAID1.
                    </div>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setConfirmKind("heal")}>
                    Heal pool
                  </button>
                </div>
              </div>
            </div>
          </Card>
        </div>
      )}

      <Card
        title="Physical Block Devices"
        sub="Connected NVMe, SATA, and USB drives with SMART health"
        icon={<IconHardDrive size={18} />}
        flush
      >
        {data.disksLoading ? (
          <div style={{ padding: 20 }}>
            <LoadingState label="Enumerating physical drives…" />
          </div>
        ) : data.disksError ? (
          <div style={{ padding: 20 }}>
            <ErrorNotice prefix="Unable to list disks" message={data.disksError} />
          </div>
        ) : !data.disks || data.disks.length === 0 ? (
          <EmptyState title="No physical disks detected" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th className="right">Capacity</th>
                  <th>Hardware Model</th>
                  <th>Bus</th>
                  <th>Role</th>
                  <th>SMART Telemetry</th>
                  {hasAdoptable && <th className="right">Pool Action</th>}
                </tr>
              </thead>
              <tbody>
                {data.disks.map((d) => (
                  <tr key={d.name}>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {d.bus === "usb" ? (
                          <IconUsb size={15} className="muted" />
                        ) : (
                          <IconHardDrive size={15} className="muted" />
                        )}
                        <div>
                          <div className="mono cell-main">{d.name}</div>
                          <div className="mono cell-dim" style={{ fontSize: 11 }}>
                            {d.path}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="right num cell-main nowrap">{size(d.size)}</td>
                    <td className="cell-muted">{d.model || "—"}</td>
                    <td>
                      {d.bus ? (
                        <span className="mono uppercase-tag">{d.bus}</span>
                      ) : (
                        <span className="dim">—</span>
                      )}
                    </td>
                    <td>
                      <Badge level={d.pool ? "accent" : d.backup ? "info" : "none"}>{d.role}</Badge>
                    </td>
                    <td>{renderSmart(d)}</td>
                    {hasAdoptable && (
                      <td className="right">
                        {d.adoptable && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => setAdoptDisk(d)}
                          >
                            Adopt into pool
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {confirmKind === "scrub" && (
        <ConfirmModal
          title="Start Btrfs pool scrub?"
          body="Reads every block across the pool and verifies it against its checksum, automatically repairing corrupt blocks from the RAID1 mirror. Runs at idle priority."
          confirmLabel="Start scrub"
          onClose={() => setConfirmKind(null)}
          onConfirm={() => {
            setConfirmKind(null);
            onRunAction(async () => {
              await apiPost("/api/storage/scrub");
            });
          }}
        />
      )}

      {confirmKind === "heal" && (
        <ConfirmModal
          title="Run pool heal & RAID1 check?"
          body="Drops devices that went missing (re-attaching internal storage first if absent) and rebalances any single-copy chunks back to RAID1. Safe no-op when the pool is healthy."
          confirmLabel="Heal pool"
          onClose={() => setConfirmKind(null)}
          onConfirm={() => {
            setConfirmKind(null);
            onRunAction(async () => {
              await apiPost("/api/storage/heal");
            });
          }}
        />
      )}

      {adoptDisk && (
        <TypedConfirmModal
          title={`Erase and adopt ${adoptDisk.name} into ${data.poolLabel}?`}
          body={adoptBody(adoptDisk)}
          word={adoptDisk.name}
          confirmLabel="Erase & adopt disk"
          onClose={() => setAdoptDisk(null)}
          onConfirm={(typed) => {
            const name = adoptDisk.name;
            setAdoptDisk(null);
            onRunAction(async () => {
              await apiPost("/api/storage/adopt", { disk: name, confirm: typed });
            });
          }}
        />
      )}
    </div>
  );
}

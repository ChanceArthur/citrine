import { useState } from "react";
import { apiPost } from "../api";
import { DiskDTO, StorageDTO } from "../types";
import { ago, clock, commas, pct, plural, size, sizeOr, spanSec } from "../format";
import { ConfirmModal, TypedConfirmModal } from "../components/Modal";
import { Badge, Card, Dot, ErrorNotice, GaugeRow, LoadingState, Spinner } from "../components/Widgets";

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
    return <LoadingState label="Reading storage…" />;
  }

  const renderSmart = (d: DiskDTO) => {
    const sm = d.smart;
    if (sm.loading) {
      return (
        <span className="cell-state dim">
          <Spinner /> asking
        </span>
      );
    }
    if (sm.error && !sm.known) {
      return (
        <span className="cell-state dim" title={sm.error}>
          <Dot level="none" /> {sm.error}
        </span>
      );
    }
    if (!sm.known) {
      return (
        <span className="cell-state dim">
          <Dot level="none" /> no SMART
        </span>
      );
    }
    const lv = sm.ok ? "ok" : "bad";
    const parts: string[] = [];
    if (sm.temp > 0) parts.push(`${sm.temp}°C`);
    if (sm.wear > 0) parts.push(`${sm.wear}% worn`);
    else if (sm.hours > 0) parts.push(spanSec(sm.hours * 3600));
    return (
      <span className="cell-state">
        <Dot level={lv} />
        <span className={`lv-${lv}`}>{sm.ok ? "ok" : "failing"}</span>
        {parts.length > 0 && <span className="mono cell-muted"> · {parts.join(" · ")}</span>}
        {sm.realloc > 0 && <span className="lv-warn mono"> · {sm.realloc} realloc</span>}
      </span>
    );
  };

  const adoptBody = (d: DiskDTO) => {
    const desc = [size(d.size), d.model].filter(Boolean).join(" ");
    let body = `Everything on ${d.name} (${desc}) is erased and it joins ${data.poolLabel}. The pool converts to RAID1 in the background.`;
    if (d.role !== "blank") {
      if (d.info && d.info.length > 0) {
        body = `It isn't blank — ${d.info.join(", ")}. ${body}`;
      } else {
        body = `It isn't blank — it has partitions. ${body}`;
      }
    }
    return body;
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Card
        title="Pool"
        sub={data.poolLabel}
        actions={
          <>
            <button type="button" className="btn btn-sm" onClick={() => setConfirmKind("scrub")}>
              Scrub now
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setConfirmKind("heal")}>
              Heal pool
            </button>
          </>
        }
      >
        {data.poolLoading ? (
          <LoadingState label="Reading the pool…" />
        ) : data.poolError ? (
          <ErrorNotice message={data.poolError} />
        ) : !data.mounted ? (
          <div className="notice-box bad">
            <strong>Nothing is mounted at {data.point}.</strong> Containers that keep data on the pool refuse to start until it is.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className={`cell-state lv-${data.healthLevel}`} style={{ fontWeight: 600 }}>
                <Dot level={data.healthLevel} />
                {data.healthText}
              </span>
              <span className="dim mono" style={{ fontSize: 12.5 }}>
                {data.point} · {plural(data.devices?.length ?? 0, "device", "devices")}
                {data.alloc?.length
                  ? " · " + data.alloc.map((a) => `${a.profile} ${a.kind}`).join(", ")
                  : ""}
              </span>
            </div>

            <GaugeRow
              label="Usage"
              frac={data.frac}
              detail={
                <span className="mono">
                  {size(data.used)} / {size(data.size)} · {size(data.free)} free
                </span>
              }
            />

            {data.devices && data.devices.length > 0 && (
              <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 8 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Device</th>
                      <th className="right">Size</th>
                      <th className="right">Used</th>
                      <th className="right">Errors</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.devices.map((dev) => (
                      <tr key={dev.devid}>
                        <td className={`mono ${dev.missing ? "lv-bad" : "cell-main"}`}>
                          {dev.path}
                          {dev.missing && " — missing"}
                        </td>
                        <td className="right mono cell-muted">{sizeOr(dev.size)}</td>
                        <td className="right mono cell-muted">{sizeOr(dev.used)}</td>
                        <td className="right mono">
                          {dev.errors === 0 ? (
                            <span className="lv-ok">✓</span>
                          ) : (
                            <span className="lv-bad">{commas(dev.errors)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!data.detailed && data.detailError && (
              <div className="dim" style={{ fontSize: 12 }}>
                Per-device sizes need root: {data.detailError}
              </div>
            )}

            <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
              {data.scrub.active ? (
                <GaugeRow
                  label="Scrub"
                  frac={data.scrub.progress}
                  tone="info"
                  detail={
                    <span className="mono">
                      {pct(data.scrub.progress)}
                      {data.scrub.left ? ` · ${data.scrub.left} left` : ""}
                    </span>
                  }
                />
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12.5 }}>
                  <span className="dim">Scrub</span>
                  {data.scrub.status ? (
                    <span className="cell-state">
                      <Dot level={data.scrub.level} />
                      <span className="muted">
                        {data.scrub.status}
                        {data.scrub.started ? ` ${ago(data.scrub.started)}` : ""}
                      </span>
                      {data.scrub.errors && (
                        <span className={`lv-${data.scrub.level}`}> · {data.scrub.errors}</span>
                      )}
                    </span>
                  ) : data.scrub.lastText ? (
                    <span className="cell-state">
                      <Dot level={data.scrub.level} />
                      <span className="muted">{data.scrub.lastText}</span>
                    </span>
                  ) : data.scrub.error ? (
                    <span className="dim">{data.scrub.error}</span>
                  ) : null}
                  {data.scrub.next && (
                    <span className="dim mono">
                      · next <span className="accent">{clock(data.scrub.next)}</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </Card>

      <Card title="Disks" flush>
        {data.disksLoading ? (
          <div style={{ padding: 14 }}>
            <LoadingState label="Listing disks…" />
          </div>
        ) : data.disksError ? (
          <div style={{ padding: 14 }}>
            <ErrorNotice prefix="Can't list disks" message={data.disksError} />
          </div>
        ) : !data.disks || data.disks.length === 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            No disks detected
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Disk</th>
                  <th className="right">Size</th>
                  <th>Model</th>
                  <th>Bus</th>
                  <th>Role</th>
                  <th>Health</th>
                  <th className="right">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.disks.map((d) => (
                  <tr key={d.name}>
                    <td className="mono cell-main">{d.name}</td>
                    <td className="right mono cell-muted">{size(d.size)}</td>
                    <td className="cell-muted">{d.model || "—"}</td>
                    <td className="mono cell-dim">{d.bus || "—"}</td>
                    <td>
                      <Badge level={d.pool ? "accent" : d.backup ? "info" : "none"}>{d.role}</Badge>
                    </td>
                    <td>{renderSmart(d)}</td>
                    <td className="right">
                      {d.adoptable && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setAdoptDisk(d)}
                        >
                          Adopt
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {confirmKind === "scrub" && (
        <ConfirmModal
          title="Scrub the pool now?"
          body="Reads every block and checks it against its checksum, repairing from the mirror. Idle priority, but it can take hours."
          confirmLabel="Scrub"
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
          title="Heal the pool?"
          body="Drops a device that went missing — adding the internal disk back first if it's absent — and converts anything unmirrored back to RAID1. This is what boot does; it only acts if something's wrong."
          confirmLabel="Heal"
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
          title={`Adopt ${adoptDisk.name} into the pool?`}
          body={adoptBody(adoptDisk)}
          word={adoptDisk.name}
          confirmLabel="Adopt disk"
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

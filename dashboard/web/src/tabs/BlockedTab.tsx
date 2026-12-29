import { useEffect, useMemo, useState } from "react";
import { BlockedDTO, ShieldEventDTO, WindowId } from "../types";
import { ago, commas, plural, stamp } from "../format";
import { Badge, BarChart, Card, ErrorNotice, Histogram, LoadingState } from "../components/Widgets";

const WINDOWS: WindowId[] = ["1h", "24h", "7d", "30d"];

export function BlockedTab({
  data,
  windowId,
  onWindowChange,
}: {
  data?: BlockedDTO;
  windowId: WindowId;
  onWindowChange: (w: WindowId) => void;
}) {
  const [blockerFilter, setBlockerFilter] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);

  const allEvents = data?.events ?? [];
  const shown = useMemo(() => {
    if (!blockerFilter) return allEvents;
    return allEvents.filter((e) => e.blocker === blockerFilter);
  }, [allEvents, blockerFilter]);

  useEffect(() => {
    if (blockerFilter && !allEvents.some((e) => e.blocker === blockerFilter)) {
      setBlockerFilter("");
    }
  }, [allEvents, blockerFilter]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [blockerFilter, windowId]);

  const selected: ShieldEventDTO | undefined = shown[Math.min(selectedIdx, Math.max(0, shown.length - 1))];
  const tr = data?.traffic;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="toolbar">
        <div className="toolbar-group">
          <div className="segmented" role="group" aria-label="Time window">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                className={`seg-btn${windowId === w ? " active" : ""}`}
                onClick={() => onWindowChange(w)}
              >
                {w}
              </button>
            ))}
          </div>
          {blockerFilter && (
            <button
              type="button"
              className="btn btn-sm btn-accent-soft"
              onClick={() => setBlockerFilter("")}
            >
              Blocker: {blockerFilter} ×
            </button>
          )}
        </div>
        <span className="dim" style={{ fontSize: 12 }}>
          Who Cloudflare stopped · click a blocker bar to filter
        </span>
      </div>

      <Card title="Stopped">
        {!tr || (!tr.ok && !tr.error) ? (
          <LoadingState label={`Asking Cloudflare about the last ${windowId}…`} />
        ) : !tr.ok && tr.error ? (
          <ErrorNotice prefix="Can't read Cloudflare's analytics" message={tr.error} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }} className="num">
              {plural(tr.stopped, "request", "requests")}{" "}
              <span className="muted" style={{ fontWeight: 400 }}>
                blocked, challenged or trapped
              </span>
            </div>
            <Histogram values={tr.histStopped} color="var(--bad)" startLabel={`${windowId} ago`} />
          </div>
        )}
      </Card>

      {!data || (!data.stopsOk && !data.stopsError) ? (
        <Card title="Stops" sub="what Cloudflare knew">
          <LoadingState label="Asking Cloudflare for its security events…" />
        </Card>
      ) : data.stopsError ? (
        <Card title="Stops" sub="what Cloudflare knew">
          <ErrorNotice prefix="Can't read Cloudflare's security events" message={data.stopsError} />
        </Card>
      ) : shown.length === 0 ? (
        <Card title="Stops" sub="what Cloudflare knew">
          <div className="empty">Nothing stopped</div>
        </Card>
      ) : (
        <div className="split-master">
          <Card
            title="Stops"
            sub={
              blockerFilter
                ? `the latest ${plural(shown.length, "event", "events")} from ${blockerFilter} of ${commas(allEvents.length)}`
                : `the latest ${plural(shown.length, "event", "events")}`
            }
            flush
          >
            <div className="table-wrap" style={{ maxHeight: 460, overflowY: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>What</th>
                    <th>From</th>
                    <th>Address</th>
                    <th>Path</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((ev, i) => (
                    <tr
                      key={`${ev.ray}-${ev.at}-${i}`}
                      className={`clickable${selectedIdx === i ? " selected" : ""}`}
                      onClick={() => setSelectedIdx(i)}
                    >
                      <td className="mono cell-muted" style={{ whiteSpace: "nowrap" }}>
                        {ago(ev.at)}
                      </td>
                      <td className="cell-trunc" style={{ maxWidth: 190 }} title={ev.blocker}>
                        {ev.blocker}
                      </td>
                      <td className="mono cell-muted">{ev.country || "—"}</td>
                      <td className="mono cell-main">{ev.ip}</td>
                      <td className="mono cell-dim cell-trunc" style={{ maxWidth: 200 }} title={ev.path}>
                        {ev.path}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {selected && (
            <Card
              title={<span className="mono">{selected.ip}</span>}
              actions={selected.count > 1 ? <Badge level="bad">{commas(selected.count)}×</Badge> : undefined}
            >
              <div className="kv-grid">
                <span className="kv-k">when</span>
                <span className="kv-v mono">
                  {stamp(selected.at)} · {ago(selected.at)}
                </span>
                <span className="kv-k">what</span>
                <span className="kv-v">{selected.what || "—"}</span>
                <span className="kv-k">rule</span>
                <span className="kv-v">{selected.rule || "—"}</span>
                <span className="kv-k">ray</span>
                <span className="kv-v mono">{selected.ray || "—"}</span>
                <span className="kv-k">address</span>
                <span className="kv-v mono">{selected.ip || "—"}</span>
                <span className="kv-k">network</span>
                <span className="kv-v mono">{selected.asn || "—"}</span>
                <span className="kv-k">country</span>
                <span className="kv-v mono">{selected.country || "—"}</span>
                <span className="kv-k">request</span>
                <span className="kv-v mono" style={{ fontSize: 12 }}>
                  {[selected.method, selected.host + selected.path].filter(Boolean).join(" ") || "—"}
                </span>
                <span className="kv-k">user-agent</span>
                <span className="kv-v mono" style={{ fontSize: 12 }}>
                  {selected.agent || "—"}
                </span>
              </div>
            </Card>
          )}
        </div>
      )}

      <div className="grid-2">
        {tr?.ok && (
          <Card title="Security">
            <BarChart items={data?.security} color="var(--bad)" />
          </Card>
        )}
        {data?.stopsOk && (
          <Card title="Blockers" sub="click to filter">
            <BarChart
              items={data.blockers}
              color="var(--warn)"
              activeLabel={blockerFilter}
              onSelect={(label) => setBlockerFilter((cur) => (cur === label ? "" : label))}
            />
          </Card>
        )}
      </div>
    </div>
  );
}

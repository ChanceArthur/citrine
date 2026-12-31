import { useEffect, useMemo, useState } from "react";
import { BlockedDTO, ShieldEventDTO, WindowId } from "../types";
import { ago, commas, plural, stamp } from "../format";
import { IconClose, IconShield } from "../components/Icons";
import {
  Badge,
  BarChart,
  Card,
  CopyCode,
  EmptyState,
  ErrorNotice,
  LoadingState,
  SearchInput,
  TimeSeriesChart,
} from "../components/Widgets";

const WINDOWS: { id: WindowId; label: string }[] = [
  { id: "1h", label: "1h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
];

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
  const [eventSearch, setEventSearch] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);

  const allEvents = data?.events ?? [];
  const shown = useMemo(() => {
    const q = eventSearch.trim().toLowerCase();
    return allEvents.filter((e) => {
      if (blockerFilter && e.blocker !== blockerFilter) return false;
      if (!q) return true;
      const hay = `${e.ip} ${e.country} ${e.asn} ${e.blocker} ${e.rule} ${e.what} ${e.path} ${e.host} ${e.ray} ${e.agent}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allEvents, blockerFilter, eventSearch]);

  useEffect(() => {
    if (blockerFilter && !allEvents.some((e) => e.blocker === blockerFilter)) {
      setBlockerFilter("");
    }
  }, [allEvents, blockerFilter]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [blockerFilter, eventSearch, windowId]);

  const selected: ShieldEventDTO | undefined = shown[Math.min(selectedIdx, Math.max(0, shown.length - 1))];
  const tr = data?.traffic;

  return (
    <div className="page-stack">
      <div className="control-bar">
        <div className="control-bar-left">
          <div className="segmented" role="group" aria-label="Security time window">
            {WINDOWS.map((w) => (
              <button
                key={w.id}
                type="button"
                className={`seg-btn${windowId === w.id ? " active" : ""}`}
                aria-pressed={windowId === w.id}
                onClick={() => onWindowChange(w.id)}
              >
                {w.label}
              </button>
            ))}
          </div>

          {blockerFilter && (
            <button
              type="button"
              className="btn btn-sm btn-accent-soft"
              onClick={() => setBlockerFilter("")}
            >
              <span>Rule: {blockerFilter}</span>
              <IconClose size={12} />
            </button>
          )}
        </div>

        <span className="field-help">Select any blocker bar below to filter security events</span>
      </div>

      <Card
        title="Mitigated Threat Volume"
        sub={
          tr?.ok
            ? `${plural(tr.stopped, "request", "requests")} blocked, challenged, or trapped over the last ${windowId}`
            : `Cloudflare WAF & shield mitigations over the last ${windowId}`
        }
        icon={<IconShield size={18} />}
        actions={
          tr?.ok ? (
            <Badge level={tr.stopped > 0 ? "bad" : "ok"}>{commas(tr.stopped)} stopped</Badge>
          ) : undefined
        }
      >
        {!tr || (!tr.ok && !tr.error) ? (
          <LoadingState label={`Querying Cloudflare security analytics for the last ${windowId}…`} />
        ) : !tr.ok && tr.error ? (
          <ErrorNotice prefix="Cloudflare analytics unavailable" message={tr.error} />
        ) : (
          <TimeSeriesChart
            values={tr.histStopped}
            color="var(--bad)"
            windowId={windowId}
            startLabel={`${windowId} ago`}
            unit="stopped requests"
          />
        )}
      </Card>

      {(tr?.ok || data?.stopsOk) && (
        <div className="grid-2">
          {data?.stopsOk && (
            <Card
              title="Top WAF Rules & Blockers"
              sub="Click a rule to filter the event log below"
              actions={
                blockerFilter ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setBlockerFilter("")}
                  >
                    Clear filter
                  </button>
                ) : undefined
              }
            >
              <BarChart
                items={data.blockers}
                color="var(--warn)"
                activeLabel={blockerFilter}
                onSelect={(label) => setBlockerFilter((cur) => (cur === label ? "" : label))}
              />
            </Card>
          )}
          {tr?.ok && (
            <Card title="Mitigation Sources" sub="Cloudflare security engine breakdown">
              <BarChart items={data?.security} color="var(--bad)" />
            </Card>
          )}
        </div>
      )}

      {!data || (!data.stopsOk && !data.stopsError) ? (
        <Card title="Security Events" sub="Individual firewall and shield mitigations">
          <LoadingState label="Querying Cloudflare firewall events…" />
        </Card>
      ) : data.stopsError ? (
        <Card title="Security Events" sub="Individual firewall and shield mitigations">
          <ErrorNotice prefix="Unable to load firewall events" message={data.stopsError} />
        </Card>
      ) : allEvents.length === 0 ? (
        <Card title="Security Events" sub="Individual firewall and shield mitigations">
          <EmptyState
            icon={<IconShield size={26} className="lv-ok" />}
            title="No threat events recorded"
            description="No requests were blocked or challenged during this time window."
          />
        </Card>
      ) : (
        <div className="split-master">
          <Card
            title="Security Event Log"
            sub={
              blockerFilter || eventSearch
                ? `Showing ${commas(shown.length)} of ${commas(allEvents.length)} events`
                : `Latest ${plural(shown.length, "mitigation event", "mitigation events")}`
            }
            icon={<IconShield size={18} />}
            actions={
              <SearchInput
                value={eventSearch}
                onChange={setEventSearch}
                placeholder="Filter IP, path, ASN, ray…"
              />
            }
            flush
          >
            {shown.length === 0 ? (
              <EmptyState
                title="No events match active filters"
                action={
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setBlockerFilter("");
                      setEventSearch("");
                    }}
                  >
                    Clear filters
                  </button>
                }
              />
            ) : (
              <div className="table-wrap" style={{ maxHeight: 480, overflowY: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Rule / Blocker</th>
                      <th>Country</th>
                      <th>Source IP</th>
                      <th>Target Path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((ev, i) => (
                      <tr
                        key={`${ev.ray}-${ev.at}-${i}`}
                        className={`clickable${selectedIdx === i ? " selected" : ""}`}
                        onClick={() => setSelectedIdx(i)}
                      >
                        <td className="num cell-muted nowrap">{ago(ev.at)}</td>
                        <td title={ev.blocker}>
                          <Badge level="warn" className="badge-trunc">
                            <span className="badge-trunc-text">{ev.blocker}</span>
                          </Badge>
                        </td>
                        <td>
                          {ev.country ? (
                            <span className="mono uppercase-tag">{ev.country}</span>
                          ) : (
                            <span className="dim">—</span>
                          )}
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span className="mono cell-main">{ev.ip}</span>
                            {ev.count > 1 && <Badge level="bad">{commas(ev.count)}×</Badge>}
                          </div>
                        </td>
                        <td className="mono cell-muted cell-trunc" style={{ maxWidth: 210 }} title={ev.path}>
                          {ev.path}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {selected && (
            <Card
              className="inspector-card"
              title={<CopyCode value={selected.ip} />}
              sub={selected.blocker || "Mitigated security event"}
              actions={
                <div style={{ display: "flex", gap: 6 }}>
                  {selected.country && <Badge level="accent">{selected.country}</Badge>}
                  {selected.count > 1 && <Badge level="bad">{commas(selected.count)}× hits</Badge>}
                </div>
              }
            >
              <div className="detail-section" style={{ borderTop: "none", paddingTop: 0 }}>
                <div className="detail-section-title">Blocked HTTP Request</div>
                <div className="code-callout mono">
                  {selected.method && <strong className="lv-bad">{selected.method} </strong>}
                  <span>{selected.host + selected.path || selected.path || "—"}</span>
                </div>
              </div>

              <dl className="detail-list">
                <div className="detail-row">
                  <dt>Timestamp</dt>
                  <dd className="num">
                    <span className="cell-main">{stamp(selected.at)}</span>
                    <span className="dim"> ({ago(selected.at)})</span>
                  </dd>
                </div>
                <div className="detail-row">
                  <dt>Action Taken</dt>
                  <dd>{selected.what || "—"}</dd>
                </div>
                {selected.rule && (
                  <div className="detail-row">
                    <dt>Matched Rule</dt>
                    <dd>{selected.rule}</dd>
                  </div>
                )}
                {selected.source && (
                  <div className="detail-row">
                    <dt>Engine Source</dt>
                    <dd className="mono">{selected.source}</dd>
                  </div>
                )}
                <div className="detail-row">
                  <dt>ASN / Network</dt>
                  <dd className="mono">{selected.asn || "—"}</dd>
                </div>
                {selected.ray && (
                  <div className="detail-row">
                    <dt>Cloudflare Ray</dt>
                    <dd>
                      <CopyCode value={selected.ray} />
                    </dd>
                  </div>
                )}
              </dl>

              <div className="detail-section">
                <div className="detail-section-title">Client User-Agent</div>
                <div className="code-callout mono">{selected.agent || "—"}</div>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

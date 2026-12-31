import { useEffect, useMemo, useState } from "react";
import { AllowedDTO, VisitorDTO, WindowId } from "../types";
import { ago, commas, httpStatusLevel, pct, plural, share, size, stamp } from "../format";
import { IconAlertTriangle, IconAnalytics, IconGlobe } from "../components/Icons";
import {
  Badge,
  BarChart,
  Card,
  CopyCode,
  EmptyState,
  ErrorNotice,
  LoadingState,
  ProgressBar,
  SearchInput,
  TimeSeriesChart,
} from "../components/Widgets";

const WINDOWS: { id: WindowId; label: string }[] = [
  { id: "1h", label: "1h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
];

function statusBarColor(label: string): string {
  const lv = httpStatusLevel(label);
  switch (lv) {
    case "ok":
      return "var(--ok)";
    case "warn":
      return "var(--warn)";
    case "bad":
      return "var(--bad)";
    default:
      return "var(--info)";
  }
}

export function AllowedTab({
  data,
  windowId,
  bots,
  onWindowChange,
  onBotsChange,
}: {
  data?: AllowedDTO;
  windowId: WindowId;
  bots: boolean;
  onWindowChange: (w: WindowId) => void;
  onBotsChange: (bots: boolean) => void;
}) {
  const [selectedIp, setSelectedIp] = useState("");
  const [visitorSearch, setVisitorSearch] = useState("");

  const items = data?.visits.items ?? [];

  const filteredVisitors = useMemo(() => {
    const q = visitorSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter((v) => {
      const hay = `${v.ip} ${v.country} ${v.agentName} ${v.agent} ${(v.paths ?? []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, visitorSearch]);

  const selected: VisitorDTO | undefined =
    filteredVisitors.find((v) => v.ip === selectedIp) ??
    items.find((v) => v.ip === selectedIp) ??
    filteredVisitors[0] ??
    items[0];

  useEffect(() => {
    if (selected && selected.ip !== selectedIp) {
      setSelectedIp(selected.ip);
    }
  }, [selected, selectedIp]);

  const tr = data?.traffic;
  const vis = data?.visits;

  const cacheReqRatio = tr ? Math.min(1, share(tr.cachedReqs, tr.totalReqs || tr.requests)) : 0;
  const cacheByteRatio = tr ? Math.min(1, share(tr.cachedBytes, tr.bytes)) : 0;

  return (
    <div className="page-stack">
      <div className="control-bar">
        <div className="control-bar-left">
          <div className="segmented" role="group" aria-label="Analytics time window">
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

          <button
            type="button"
            className={`btn btn-sm${bots ? " btn-accent-soft" : ""}`}
            aria-pressed={bots}
            onClick={() => onBotsChange(!bots)}
          >
            <span>{bots ? "Showing bot traffic" : "Excluding bots"}</span>
            {!bots && (tr?.botReqs ?? 0) > 0 && (
              <Badge>{commas(tr!.botReqs)} hidden</Badge>
            )}
          </button>
        </div>

        <span className="field-help">Allowed eyeball requests passing Cloudflare edge</span>
      </div>

      {!tr || (!tr.ok && !tr.error) ? (
        <Card title="Edge Traffic">
          <LoadingState label={`Querying Cloudflare analytics for the last ${windowId}…`} />
        </Card>
      ) : !tr.ok && tr.error ? (
        <Card title="Edge Traffic">
          <ErrorNotice prefix="Cloudflare analytics unavailable" message={tr.error} />
        </Card>
      ) : (
        <>
          <section className="edge-kpi-grid" aria-label="Traffic summary metrics">
            <div className="kpi-tile">
              <span className="mini-stat-label">Allowed Requests</span>
              <div className="kpi-tile-val num">{commas(tr.requests)}</div>
              <span className="kpi-tile-sub">
                {bots
                  ? "Includes automated & verified bots"
                  : tr.botReqs > 0
                    ? `${commas(tr.botReqs)} bot requests filtered`
                    : "Human eyeball traffic"}
              </span>
            </div>

            <div className="kpi-tile">
              <span className="mini-stat-label">Unique Visits</span>
              <div className="kpi-tile-val num">{commas(tr.visits)}</div>
              <span className="kpi-tile-sub num">
                {bots ? `${commas(tr.pageViews)} total page views` : `Over last ${windowId}`}
              </span>
            </div>

            <div className="kpi-tile">
              <span className="mini-stat-label">Bandwidth Served</span>
              <div className="kpi-tile-val num">{size(tr.bytes)}</div>
              <span className="kpi-tile-sub num">{pct(cacheByteRatio)} from edge cache</span>
            </div>

            <div className="kpi-tile">
              <span className="mini-stat-label">Cache Hit Ratio</span>
              <div className="kpi-tile-val num">{pct(cacheReqRatio)}</div>
              <div style={{ marginTop: 4 }}>
                <ProgressBar frac={cacheReqRatio} tone="info" height={6} />
              </div>
            </div>

            <div className="kpi-tile">
              <span className="mini-stat-label">Origin Latency & Errors</span>
              <div className="kpi-tile-val num">
                {tr.originP50 > 0 ? `${tr.originP50.toFixed(0)} ms` : `${(tr.status5xx * 100).toFixed(1)}% 5xx`}
              </div>
              <span className="kpi-tile-sub num">
                {tr.originP95 > 0 ? `p95 ${tr.originP95.toFixed(0)} ms · ` : ""}
                4xx {(tr.status4xx * 100).toFixed(1)}% · 5xx {(tr.status5xx * 100).toFixed(1)}%
              </span>
            </div>
          </section>

          <Card
            title="Request Volume Over Time"
            sub={`Eyeball traffic distribution across the last ${windowId}`}
            icon={<IconAnalytics size={18} />}
          >
            <TimeSeriesChart
              values={tr.hist}
              color="var(--accent)"
              windowId={windowId}
              startLabel={`${windowId} ago`}
              unit="requests"
            />
          </Card>
        </>
      )}

      {vis?.gapAt && (
        <div className="notice-box warn">
          <IconAlertTriangle size={17} className="notice-icon" />
          <div>
            <strong>Cloudflare served requests at {stamp(vis.gapAt)} not present in the local visit log.</strong>{" "}
            The <code>citrine-visits</code> Worker tail may have been offline or the shield Worker is not deployed.
          </div>
        </div>
      )}

      {!vis || (!vis.ok && !vis.error) ? (
        <Card title="Live Visitor Log" sub="Real-time requests captured by Worker tail">
          <LoadingState label={`Reading visit journal for the last ${windowId}…`} />
        </Card>
      ) : vis.error ? (
        <Card title="Live Visitor Log" sub="Real-time requests captured by Worker tail">
          <ErrorNotice prefix="Unable to read visit log" message={vis.error} />
        </Card>
      ) : items.length === 0 ? (
        <Card
          title="Live Visitor Log"
          sub={`${plural(vis.requests, "request", "requests")} from ${plural(vis.totalVisitors, "address", "addresses")}`}
        >
          <EmptyState
            icon={<IconGlobe size={26} />}
            title={!bots && vis.hiddenBots > 0 ? "Only automated bot visits recorded" : "No visitors recorded in this window"}
            description={
              !bots && vis.hiddenBots > 0
                ? `${plural(vis.hiddenBots, "bot address", "bot addresses")} hidden by the active bot filter.`
                : "Requests passing the shield Worker appear here in real time."
            }
            action={
              !bots && vis.hiddenBots > 0 ? (
                <button type="button" className="btn btn-sm" onClick={() => onBotsChange(true)}>
                  Show {plural(vis.hiddenBots, "bot", "bots")}
                </button>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <div className="split-master">
          <Card
            title="Visitors"
            sub={`${plural(vis.requests, "request", "requests")} across ${plural(vis.totalVisitors, "IP address", "IP addresses")}`}
            icon={<IconGlobe size={18} />}
            actions={
              <SearchInput
                value={visitorSearch}
                onChange={setVisitorSearch}
                placeholder="Filter IP, country, path…"
              />
            }
            flush
          >
            {filteredVisitors.length === 0 ? (
              <EmptyState title="No visitors match your search" />
            ) : (
              <div className="table-wrap" style={{ maxHeight: 480, overflowY: "auto" }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Last Seen</th>
                      <th>Country</th>
                      <th>Client IP</th>
                      <th className="right">Requests</th>
                      <th>Status</th>
                      <th>Client</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredVisitors.map((v) => (
                      <tr
                        key={v.ip}
                        className={`clickable${selected?.ip === v.ip ? " selected" : ""}`}
                        onClick={() => setSelectedIp(v.ip)}
                      >
                        <td className="num cell-muted nowrap">{ago(v.last)}</td>
                        <td>
                          {v.country ? (
                            <span className="mono uppercase-tag">{v.country}</span>
                          ) : (
                            <span className="dim">—</span>
                          )}
                        </td>
                        <td>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span className="mono cell-main">{v.ip}</span>
                            {v.bot && <Badge level="warn">Bot</Badge>}
                          </div>
                        </td>
                        <td className="right num cell-main">{commas(v.requests)}</td>
                        <td>
                          {v.status > 0 ? (
                            <Badge level={httpStatusLevel(v.status)}>{v.status}</Badge>
                          ) : (
                            <span className="dim">—</span>
                          )}
                        </td>
                        <td className="cell-muted cell-trunc" title={v.agent}>
                          {v.agentName}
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
              sub={selected.agentName || "Visitor session details"}
              actions={
                <div style={{ display: "flex", gap: 6 }}>
                  {selected.country && <Badge level="accent">{selected.country}</Badge>}
                  {selected.bot && <Badge level="warn">Bot</Badge>}
                  {selected.status > 0 && (
                    <Badge level={httpStatusLevel(selected.status)}>HTTP {selected.status}</Badge>
                  )}
                </div>
              }
            >
              <dl className="detail-list">
                <div className="detail-row">
                  <dt>First Seen</dt>
                  <dd className="num">{stamp(selected.first)}</dd>
                </div>
                <div className="detail-row">
                  <dt>Last Activity</dt>
                  <dd className="num">
                    <span className="cell-main">{ago(selected.last)}</span>
                    <span className="dim"> ({stamp(selected.last)})</span>
                  </dd>
                </div>
                <div className="detail-row">
                  <dt>Total Requests</dt>
                  <dd className="num cell-main">{commas(selected.requests)}</dd>
                </div>
                {selected.referer && (
                  <div className="detail-row">
                    <dt>Referer</dt>
                    <dd className="mono" style={{ fontSize: 12 }}>
                      {selected.referer}
                    </dd>
                  </div>
                )}
              </dl>

              <div className="detail-section">
                <div className="detail-section-title">User-Agent String</div>
                <div className="code-callout mono">{selected.agent || "—"}</div>
              </div>

              {selected.paths && selected.paths.length > 0 && (
                <div className="detail-section">
                  <div className="detail-section-title">
                    Recent Requested Paths ({selected.paths.length})
                  </div>
                  <div className="path-list">
                    {selected.paths.map((p, i) => (
                      <div key={i} className="path-row mono">
                        {p}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selected.cf && Object.keys(selected.cf).length > 0 && (
                <div className="detail-section">
                  <div className="detail-section-title">Cloudflare Edge Properties</div>
                  <dl className="detail-list compact">
                    {Object.keys(selected.cf)
                      .sort()
                      .map((k) => (
                        <div key={k} className="detail-row">
                          <dt className="mono">{k}</dt>
                          <dd className="mono">{selected.cf[k] || "—"}</dd>
                        </div>
                      ))}
                  </dl>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {tr?.ok && (
        <div className="grid-2">
          <Card title="Top Countries" sub="Eyeball requests by client country">
            <BarChart items={tr.countries} color="var(--accent)" />
          </Card>
          <Card title="Top Paths" sub="Most requested URI paths">
            <BarChart items={tr.paths} color="var(--accent)" />
          </Card>
          <Card title="HTTP Status Codes" sub="Edge response status breakdown">
            <BarChart items={tr.statuses} colorFor={statusBarColor} />
          </Card>
          <Card title="Edge Cache Outcomes" sub="Cloudflare cache hit & miss distribution">
            <BarChart items={tr.cache} color="var(--info)" />
          </Card>
          {bots && (
            <Card title="Verified Bots" sub="Crawler traffic by bot category">
              <BarChart items={tr.bots} color="var(--warn)" />
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

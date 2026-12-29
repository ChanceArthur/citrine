import { useEffect, useState } from "react";
import { AllowedDTO, VisitorDTO, WindowId } from "../types";
import { ago, commas, pct, plural, share, size, stamp } from "../format";
import { BarChart, Card, ErrorNotice, Histogram, LoadingState } from "../components/Widgets";

const WINDOWS: WindowId[] = ["1h", "24h", "7d", "30d"];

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
  const items = data?.visits.items ?? [];
  const selected: VisitorDTO | undefined = items.find((v) => v.ip === selectedIp) ?? items[0];

  useEffect(() => {
    if (selected && selected.ip !== selectedIp) {
      setSelectedIp(selected.ip);
    }
  }, [selected, selectedIp]);

  const tr = data?.traffic;
  const vis = data?.visits;

  const trafficSub = bots
    ? "including bots"
    : tr?.ok && tr.botReqs > 0
      ? `hiding ${plural(tr.botReqs, "bot request", "bot requests")}`
      : "bots hidden";

  const visitorsSub = !vis?.ok
    ? "what reached the site"
    : `${plural(vis.requests, "request", "requests")} from ${plural(vis.totalVisitors, "address", "addresses")}` +
      (vis.hiddenBots > 0
        ? bots
          ? ` · including ${plural(vis.hiddenBots, "bot", "bots")}`
          : ` · ${plural(vis.hiddenBots, "bot", "bots")} hidden`
        : "");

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
          <button
            type="button"
            className={`btn btn-sm${bots ? " btn-accent-soft" : ""}`}
            onClick={() => onBotsChange(!bots)}
          >
            {bots ? "Hide bots" : "Show bots"}
          </button>
        </div>
        <span className="dim" style={{ fontSize: 12 }}>
          Who Cloudflare let through
        </span>
      </div>

      <Card title="Traffic" sub={trafficSub}>
        {!tr || (!tr.ok && !tr.error) ? (
          <LoadingState label={`Asking Cloudflare about the last ${windowId}…`} />
        ) : !tr.ok && tr.error ? (
          <ErrorNotice prefix="Can't read Cloudflare's analytics" message={tr.error} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }} className="num">
              {plural(tr.requests, "request", "requests")}
              <span className="dim"> · </span>
              {plural(tr.visits, "visit", "visits")}
              {bots && (
                <>
                  <span className="dim"> · </span>
                  {plural(tr.pageViews, "page view", "page views")}
                </>
              )}
            </div>
            <div className="muted num" style={{ fontSize: 12.5 }}>
              {size(tr.bytes)} served · cache answered{" "}
              {pct(Math.min(1, share(tr.cachedReqs, tr.totalReqs || tr.requests)))} of requests,{" "}
              {pct(Math.min(1, share(tr.cachedBytes, tr.bytes)))} of bytes
            </div>
            <div className="muted mono" style={{ fontSize: 12.5 }}>
              4xx {(tr.status4xx * 100).toFixed(1)}% · 5xx {(tr.status5xx * 100).toFixed(1)}%
              {tr.originP50 > 0 && ` · origin p50 ${tr.originP50.toFixed(0)} ms, p95 ${tr.originP95.toFixed(0)} ms`}
            </div>
            <Histogram values={tr.hist} color="var(--accent)" startLabel={`${windowId} ago`} />
          </div>
        )}
      </Card>

      {vis?.gapAt && (
        <div className="notice-box warn">
          <strong>Cloudflare served requests at {stamp(vis.gapAt)} the visit log doesn't have.</strong>{" "}
          <code>citrine-visits</code>' tail may be down, or the shield isn't deployed.
        </div>
      )}

      {!vis || (!vis.ok && !vis.error) ? (
        <Card title="Visitors" sub="what reached the site">
          <LoadingState label={`Reading the visit log for the last ${windowId}…`} />
        </Card>
      ) : vis.error ? (
        <Card title="Visitors" sub="what reached the site">
          <ErrorNotice prefix="Can't read the visit log" message={vis.error} />
        </Card>
      ) : items.length === 0 ? (
        <Card title="Visitors" sub={visitorsSub}>
          <div className="empty">
            {!bots && vis.hiddenBots > 0 ? (
              <span>
                Only bots so far —{" "}
                <button type="button" className="btn btn-sm" onClick={() => onBotsChange(true)}>
                  Show {plural(vis.hiddenBots, "bot", "bots")}
                </button>
              </span>
            ) : (
              "Nobody yet"
            )}
          </div>
        </Card>
      ) : (
        <div className="split-master">
          <Card title="Visitors" sub={visitorsSub} flush>
            <div className="table-wrap" style={{ maxHeight: 460, overflowY: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Seen</th>
                    <th>From</th>
                    <th>Address</th>
                    <th className="right">Reqs</th>
                    <th>Agent</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((v) => (
                    <tr
                      key={v.ip}
                      className={`clickable${selected?.ip === v.ip ? " selected" : ""}`}
                      onClick={() => setSelectedIp(v.ip)}
                    >
                      <td className="mono cell-muted" style={{ whiteSpace: "nowrap" }}>
                        {ago(v.last)}
                      </td>
                      <td className="mono cell-muted">{v.country || "—"}</td>
                      <td className="mono cell-main">{v.ip}</td>
                      <td className="right mono">{commas(v.requests)}</td>
                      <td className="cell-dim cell-trunc" title={v.agent}>
                        {v.agentName}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {selected && (
            <Card title={<span className="mono">{selected.ip}</span>} sub={selected.country || undefined}>
              <div className="kv-grid">
                <span className="kv-k">first seen</span>
                <span className="kv-v mono">{stamp(selected.first)}</span>
                <span className="kv-k">last seen</span>
                <span className="kv-v mono">
                  {stamp(selected.last)} · {ago(selected.last)}
                </span>
                <span className="kv-k">requests</span>
                <span className="kv-v mono">
                  {commas(selected.requests)} · last answered {selected.status}
                </span>
                <span className="kv-k">user-agent</span>
                <span className="kv-v mono" style={{ fontSize: 12 }}>
                  {selected.agent || "—"}
                </span>
                {selected.referer && (
                  <>
                    <span className="kv-k">referer</span>
                    <span className="kv-v mono" style={{ fontSize: 12 }}>
                      {selected.referer}
                    </span>
                  </>
                )}
              </div>

              {selected.cf && Object.keys(selected.cf).length > 0 && (
                <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                  <div className="dim" style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 6 }}>
                    CF headers
                  </div>
                  <div className="kv-grid">
                    {Object.keys(selected.cf)
                      .sort()
                      .map((k) => (
                        <div key={k} style={{ display: "contents" }}>
                          <span className="kv-k mono" style={{ fontSize: 11.5 }}>
                            {k}
                          </span>
                          <span className="kv-v mono" style={{ fontSize: 11.5 }}>
                            {selected.cf[k] || "—"}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {selected.paths && selected.paths.length > 0 && (
                <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                  <div className="dim" style={{ fontSize: 11, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 6 }}>
                    Latest paths
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    {selected.paths.map((p, i) => (
                      <code key={i} className="soft" style={{ fontSize: 12, wordBreak: "break-all" }}>
                        {p}
                      </code>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {tr?.ok && (
        <div className="grid-2">
          <Card title="Countries">
            <BarChart items={tr.countries} color="var(--accent)" />
          </Card>
          <Card title="Paths">
            <BarChart items={tr.paths} color="var(--accent)" />
          </Card>
          <Card title="Status codes">
            <BarChart items={tr.statuses} color="var(--info)" />
          </Card>
          <Card title="Cache">
            <BarChart items={tr.cache} color="var(--info)" />
          </Card>
          {bots && (
            <Card title="Verified bots">
              <BarChart items={tr.bots} color="var(--warn)" />
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

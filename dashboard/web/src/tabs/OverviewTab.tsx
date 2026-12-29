import { LogSourceDTO, OverviewDTO, TabId } from "../types";
import { alertTime, clock, pair, rate } from "../format";
import { Card, Dot, ErrorNotice, GaugeRow, LoadingState, Sparkline, Spinner } from "../components/Widgets";

const healthTarget: Record<string, TabId> = {
  Containers: "containers",
  Pool: "storage",
  Tailnet: "network",
  Backups: "backups",
  Updates: "system",
  Cloudflare: "blocked",
  Units: "services",
};

export function OverviewTab({
  data,
  shieldEnabled,
  onNavigate,
  onOpenLogs,
}: {
  data?: OverviewDTO;
  shieldEnabled: boolean;
  onNavigate: (tab: TabId) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
}) {
  if (!data) {
    return <LoadingState label="Reading machine overview…" />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="grid-overview">
        <Card title="Health">
          <div className="health-list">
            {data.health.map((row) => {
              const target =
                row.label === "Cloudflare"
                  ? shieldEnabled
                    ? "allowed"
                    : "blocked"
                  : healthTarget[row.label] ?? "overview";
              return (
                <button
                  key={row.label}
                  type="button"
                  className="health-row"
                  onClick={() => onNavigate(target)}
                >
                  {row.loading ? <Spinner /> : <Dot level={row.level} />}
                  <span className="health-label">{row.label}</span>
                  <span className="health-text">{row.text}</span>
                </button>
              );
            })}
          </div>
        </Card>

        <Card title="Machine">
          <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
            <GaugeRow
              label="CPU"
              frac={data.cpu}
              detail={<Sparkline values={data.cpuHist} maxValue={1} color="var(--accent)" />}
            />
            <GaugeRow
              label="Memory"
              frac={data.mem}
              detail={data.memTotal > 0 ? <span className="mono">{pair(data.memUsed, data.memTotal)}</span> : "—"}
            />
            {data.poolLoading ? (
              <div className="gauge-row">
                <span className="gauge-label">Pool</span>
                <span className="dim" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Spinner /> checking
                </span>
              </div>
            ) : data.poolMounted ? (
              <GaugeRow
                label="Pool"
                frac={data.poolFrac}
                detail={<span className="mono">{pair(data.poolUsed, data.poolSize)}</span>}
              />
            ) : (
              <div className="gauge-row">
                <span className="gauge-label">Pool</span>
                <span className="lv-bad">not mounted</span>
              </div>
            )}

            <div className="gauge-row">
              <span className="gauge-label">Network</span>
              <div className="mono" style={{ gridColumn: "2 / 4", fontSize: 12.5 }}>
                <span className="dim">↓ </span>
                <span className="soft">{rate(data.rxRate)}</span>
                <span className="dim" style={{ marginLeft: 14 }}>↑ </span>
                <span className="soft">{rate(data.txRate)}</span>
              </div>
              <div className="gauge-detail">
                <Sparkline values={data.netHist} color="var(--info)" />
              </div>
            </div>

            <div className="facts-row mono">
              {data.temp > 0 && (
                <span>
                  <span className="dim">temp </span>
                  <span className={`lv-${data.tempLevel}`}>{data.temp.toFixed(0)}°C</span>
                </span>
              )}
              <span>
                <span className="dim">load </span>
                <span className="soft">
                  {data.load[0].toFixed(2)} {data.load[1].toFixed(2)} {data.load[2].toFixed(2)}
                </span>
              </span>
              {data.cores > 0 && (
                <span>
                  <span className="dim">cores </span>
                  <span className="soft">{data.cores}</span>
                </span>
              )}
              {data.kernel && (
                <span>
                  <span className="dim">kernel </span>
                  <span className="soft">{data.kernel}</span>
                </span>
              )}
            </div>
          </div>
        </Card>
      </div>

      <div className="grid-overview">
        <Card
          title="Recent errors"
          sub="last 24h"
          actions={
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => onOpenLogs({ label: "Everything", unit: "", user: false })}
            >
              Open logs
            </button>
          }
        >
          {data.alertsError ? (
            <ErrorNotice message={data.alertsError} />
          ) : data.alertsLoading ? (
            <LoadingState label="Reading the journal…" />
          ) : !data.alerts || data.alerts.length === 0 ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }} className="muted">
              <Dot level="ok" />
              <span>None in the last day</span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {data.alerts.map((al, i) => (
                <div key={i} className="log-row bad mono" style={{ fontSize: 12 }}>
                  <span className="log-ts">{alertTime(al.at)}</span>
                  {al.source && <span className="log-src">{al.source}</span>}
                  <span className="log-msg">{al.msg}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Coming up"
          actions={
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => onNavigate("services")}>
              All services
            </button>
          }
        >
          {data.unitsLoading ? (
            <LoadingState label="Reading timers…" />
          ) : !data.upcoming || data.upcoming.length === 0 ? (
            <div className="dim">No timers scheduled</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {data.upcoming.map((tm) => (
                <div
                  key={tm.id}
                  style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12 }}
                >
                  <span className="soft">{tm.name}</span>
                  <span className="accent mono" style={{ fontSize: 12.5 }}>
                    {clock(tm.next)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

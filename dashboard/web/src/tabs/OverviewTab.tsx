import { ReactNode } from "react";
import { Level, LogSourceDTO, MetaDTO, OverviewDTO, TabId } from "../types";
import { alertTime, clock, pair, pct, rate, size, until } from "../format";
import {
  IconActivity,
  IconAlertTriangle,
  IconAnalytics,
  IconBox,
  IconCheckCircle,
  IconChevronRight,
  IconClock,
  IconCloudUpload,
  IconCpu,
  IconGlobe,
  IconHardDrive,
  IconScrollText,
  IconServer,
  IconShield,
} from "../components/Icons";
import {
  Badge,
  Card,
  EmptyState,
  ErrorNotice,
  LoadingState,
  ProgressBar,
  RingGauge,
  Sparkline,
  Spinner,
} from "../components/Widgets";

const healthTarget: Record<string, TabId> = {
  Containers: "containers",
  Pool: "storage",
  Tailnet: "network",
  Backups: "backups",
  Updates: "system",
  Cloudflare: "blocked",
  Units: "services",
};

function subsystemIcon(label: string, shieldEnabled: boolean): ReactNode {
  switch (label) {
    case "Containers":
      return <IconBox size={18} />;
    case "Pool":
      return <IconHardDrive size={18} />;
    case "Tailnet":
      return <IconGlobe size={18} />;
    case "Backups":
      return <IconCloudUpload size={18} />;
    case "Updates":
      return <IconServer size={18} />;
    case "Cloudflare":
      return shieldEnabled ? <IconAnalytics size={18} /> : <IconShield size={18} />;
    case "Units":
      return <IconActivity size={18} />;
    default:
      return <IconCpu size={18} />;
  }
}

function subsystemTitle(label: string): string {
  switch (label) {
    case "Pool":
      return "Storage Pool";
    case "Updates":
      return "OS Updates";
    case "Cloudflare":
      return "Cloudflare Edge";
    case "Units":
      return "Systemd Units";
    default:
      return label;
  }
}

function levelWord(level: Level, loading?: boolean): string {
  if (loading) return "Checking";
  switch (level) {
    case "ok":
      return "Healthy";
    case "info":
      return "Active";
    case "warn":
      return "Attention";
    case "bad":
      return "Issue";
    default:
      return "Status";
  }
}

export function OverviewTab({
  data,
  meta,
  shieldEnabled,
  onNavigate,
  onOpenLogs,
}: {
  data?: OverviewDTO;
  meta?: MetaDTO;
  shieldEnabled: boolean;
  onNavigate: (tab: TabId) => void;
  onOpenLogs: (src: LogSourceDTO) => void;
}) {
  if (!data) {
    return <LoadingState label="Collecting host telemetry…" />;
  }

  const memFree = Math.max(0, data.memTotal - data.memUsed);

  return (
    <div className="page-stack">
      <section className="telemetry-grid" aria-label="Host resource metrics">
        <div className="metric-card">
          <div className="metric-card-top">
            <div className="metric-info">
              <span className="metric-label">CPU & Compute</span>
              <div className="metric-hero num">{pct(data.cpu)}</div>
              <div className="metric-sub num">
                Load {data.load[0].toFixed(2)} · {data.load[1].toFixed(2)} · {data.load[2].toFixed(2)}
              </div>
            </div>
            <RingGauge frac={data.cpu} size={68} strokeWidth={6.5} />
          </div>
          <div className="metric-spark">
            <Sparkline values={data.cpuHist} maxValue={1} color="var(--accent)" height={30} responsive />
          </div>
          <div className="metric-foot">
            <span>{data.cores > 0 ? `${data.cores} CPU cores` : "Processor utilization"}</span>
            {data.temp > 0 && (
              <Badge level={data.tempLevel}>{data.temp.toFixed(0)}°C</Badge>
            )}
          </div>
        </div>

        <div className="metric-card">
          <div className="metric-card-top">
            <div className="metric-info">
              <span className="metric-label">System Memory</span>
              <div className="metric-hero num">{pct(data.mem)}</div>
              <div className="metric-sub num">
                {data.memTotal > 0 ? pair(data.memUsed, data.memTotal) : "—"}
              </div>
            </div>
            <RingGauge frac={data.mem} size={68} strokeWidth={6.5} />
          </div>
          <div className="metric-bar-wrap">
            <ProgressBar frac={data.mem} height={7} />
          </div>
          <div className="metric-foot">
            <span className="num nowrap">
              {data.memTotal > 0 ? `${size(memFree)} free` : "RAM allocation"}
            </span>
            {(data.kernel || meta?.kernel) && (
              <span
                className="mono dim"
                style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                title={`Linux ${data.kernel || meta?.kernel}`}
              >
                {(data.kernel || meta?.kernel || "").split("-")[0]}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="metric-card interactive"
          onClick={() => onNavigate("storage")}
        >
          <div className="metric-card-top">
            <div className="metric-info">
              <span className="metric-label">Storage Pool</span>
              <div className="metric-hero num">
                {data.poolLoading ? "…" : data.poolMounted ? pct(data.poolFrac) : "Offline"}
              </div>
              <div className="metric-sub num">
                {data.poolLoading
                  ? "Inspecting Btrfs pool…"
                  : data.poolMounted
                    ? pair(data.poolUsed, data.poolSize)
                    : "Pool is not mounted"}
              </div>
            </div>
            {data.poolLoading ? (
              <Spinner size={24} />
            ) : data.poolMounted ? (
              <RingGauge frac={data.poolFrac} size={68} strokeWidth={6.5} />
            ) : (
              <Badge level="bad">Unmounted</Badge>
            )}
          </div>
          <div className="metric-bar-wrap">
            <ProgressBar
              frac={data.poolMounted ? data.poolFrac : 0}
              tone={!data.poolMounted && !data.poolLoading ? "bad" : undefined}
              height={7}
            />
          </div>
          <div className="metric-foot">
            <span className="num">
              {data.poolMounted && data.poolSize > data.poolUsed
                ? `${size(data.poolSize - data.poolUsed)} free`
                : "Btrfs RAID1 data volume"}
            </span>
            <span className="metric-link">
              Storage <IconChevronRight size={13} />
            </span>
          </div>
        </button>

        <button
          type="button"
          className="metric-card interactive"
          onClick={() => onNavigate("network")}
        >
          <div className="metric-card-top">
            <div className="metric-info" style={{ width: "100%" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span className="metric-label">Network Throughput</span>
                <Badge level="info" dot>
                  Live
                </Badge>
              </div>
              <div className="net-rates-grid">
                <div className="net-rate-box">
                  <span className="net-rate-dir">Inbound ↓</span>
                  <span className="net-rate-val num">{rate(data.rxRate)}</span>
                </div>
                <div className="net-rate-box">
                  <span className="net-rate-dir">Outbound ↑</span>
                  <span className="net-rate-val num">{rate(data.txRate)}</span>
                </div>
              </div>
            </div>
          </div>
          <div className="metric-spark">
            <Sparkline values={data.netHist} color="var(--info)" height={30} responsive />
          </div>
          <div className="metric-foot">
            <span>Physical interface traffic</span>
            <span className="metric-link">
              Network <IconChevronRight size={13} />
            </span>
          </div>
        </button>
      </section>

      <section aria-label="Subsystem health">
        <div className="section-heading-row">
          <h2 className="section-heading">Subsystem Status</h2>
          <span className="section-sub">Select any subsystem to inspect or manage</span>
        </div>
        <div className="subsystem-grid">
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
                className={`subsystem-card tone-${row.level}`}
                onClick={() => onNavigate(target)}
              >
                <div className={`subsystem-icon-wrap ${row.level}`}>
                  {subsystemIcon(row.label, shieldEnabled)}
                </div>
                <div className="subsystem-content">
                  <div className="subsystem-top">
                    <span className="subsystem-name">{subsystemTitle(row.label)}</span>
                    <Badge level={row.level} dot={!row.loading}>
                      {row.loading && <Spinner size={10} />}
                      {levelWord(row.level, row.loading)}
                    </Badge>
                  </div>
                  <div className="subsystem-text">{row.text}</div>
                </div>
                <IconChevronRight size={15} className="subsystem-arrow" />
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid-2">
        <Card
          title="Recent System Errors"
          sub="Priority-3 journal events over the last 24 hours"
          icon={<IconAlertTriangle size={17} />}
          actions={
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onOpenLogs({ label: "System Journal", unit: "", user: false })}
            >
              <IconScrollText size={14} />
              <span>Explore journal</span>
            </button>
          }
        >
          {data.alertsError ? (
            <ErrorNotice message={data.alertsError} />
          ) : data.alertsLoading ? (
            <LoadingState label="Scanning journal for errors…" />
          ) : !data.alerts || data.alerts.length === 0 ? (
            <EmptyState
              icon={<IconCheckCircle size={24} className="lv-ok" />}
              title="All clear over the last 24 hours"
              description="No error-priority messages were recorded in the systemd journal."
            />
          ) : (
            <div className="alert-feed">
              {data.alerts.map((al, i) => (
                <div key={i} className="alert-item">
                  <div className="alert-item-head">
                    <span className="alert-source mono">{al.source || "system"}</span>
                    <span className="alert-time num">{alertTime(al.at)}</span>
                  </div>
                  <div className="alert-msg mono">{al.msg}</div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Scheduled Automation"
          sub="Upcoming systemd maintenance & sync timers"
          icon={<IconClock size={17} />}
          actions={
            <button type="button" className="btn btn-sm" onClick={() => onNavigate("services")}>
              <span>All schedules</span>
              <IconChevronRight size={13} />
            </button>
          }
        >
          {data.unitsLoading ? (
            <LoadingState label="Reading systemd timers…" />
          ) : !data.upcoming || data.upcoming.length === 0 ? (
            <EmptyState
              title="No active timers scheduled"
              description="Scheduled jobs appear here when systemd timers are active."
            />
          ) : (
            <div className="schedule-list">
              {data.upcoming.map((tm) => (
                <button
                  key={tm.id}
                  type="button"
                  className="schedule-item"
                  onClick={() => onNavigate("services")}
                >
                  <div className="schedule-item-left">
                    <span className="schedule-dot" />
                    <div className="schedule-info">
                      <div className="schedule-name">{tm.name}</div>
                      <div className="schedule-unit mono">{tm.id}</div>
                    </div>
                  </div>
                  <div className="schedule-item-right">
                    <Badge level="accent">{until(tm.next)}</Badge>
                    <span className="schedule-clock num">{clock(tm.next)}</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

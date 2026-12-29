import { ReactNode, useState } from "react";
import { CountDTO, Level } from "../types";
import { commas, pct } from "../format";

export function Dot({ level }: { level: Level }) {
  return <span className={`dot ${level}`} aria-hidden="true" />;
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function Badge({
  level = "none",
  children,
}: {
  level?: Level | "accent";
  children: ReactNode;
}) {
  return <span className={`badge ${level}`}>{children}</span>;
}

export function Card({
  title,
  sub,
  actions,
  flush,
  className = "",
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`}>
      <div className="card-head">
        <div className="card-title-group">
          <h2 className="card-title">{title}</h2>
          {sub && <span className="card-sub">{sub}</span>}
        </div>
        {actions && <div className="card-actions">{actions}</div>}
      </div>
      <div className={`card-body${flush ? " flush" : ""}`}>{children}</div>
    </section>
  );
}

export function usageTone(frac: number): "" | "warn" | "bad" {
  if (frac >= 0.9) return "bad";
  if (frac >= 0.75) return "warn";
  return "";
}

export function GaugeRow({
  label,
  frac,
  tone,
  detail,
}: {
  label: string;
  frac: number;
  tone?: "" | "warn" | "bad" | "info";
  detail?: ReactNode;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  const fillTone = tone ?? usageTone(clamped);
  return (
    <div className="gauge-row">
      <span className="gauge-label">{label}</span>
      <div className="gauge-track">
        <div className={`gauge-fill ${fillTone}`} style={{ width: `${(clamped * 100).toFixed(1)}%` }} />
      </div>
      <span className="gauge-pct">{pct(clamped)}</span>
      <div className="gauge-detail">{detail}</div>
    </div>
  );
}

export function Sparkline({
  values,
  maxValue = 0,
  color = "var(--accent)",
  width = 116,
  height = 20,
}: {
  values?: number[];
  maxValue?: number;
  color?: string;
  width?: number;
  height?: number;
}) {
  if (!values || values.length < 2) {
    return <span className="dim" style={{ fontSize: 11 }}>—</span>;
  }
  let top = maxValue;
  if (top <= 0) {
    for (const v of values) if (v > top) top = v;
  }
  if (top <= 0) top = 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - 2 - (Math.max(0, Math.min(top, v)) / top) * (height - 4);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `0,${height} ${pts.join(" ")} ${width},${height}`;
  return (
    <svg className="sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polygon points={area} fill={color} opacity="0.14" />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function Histogram({
  values,
  color = "var(--accent)",
  startLabel,
  endLabel = "now",
}: {
  values?: number[];
  color?: string;
  startLabel: string;
  endLabel?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!values || values.length === 0 || !values.some((x) => x > 0)) {
    return null;
  }
  let top = 0;
  for (const v of values) if (v > top) top = v;
  if (top <= 0) top = 1;
  const n = values.length;
  const vw = 480;
  const vh = 76;
  const gap = 2;
  const bw = (vw - gap * (n - 1)) / n;

  return (
    <div className="histogram-wrap">
      <svg className="histogram-svg" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none">
        {values.map((v, i) => {
          const h = v > 0 ? Math.max(2.5, (v / top) * (vh - 4)) : 1.5;
          const x = i * (bw + gap);
          const y = vh - h;
          const active = hoverIdx === i;
          return (
            <rect
              key={i}
              x={x}
              y={y}
              width={Math.max(1, bw)}
              height={h}
              rx={1.5}
              fill={v > 0 ? color : "var(--border)"}
              opacity={hoverIdx === null || active ? (v > 0 ? 0.9 : 0.45) : 0.45}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <title>{commas(Math.round(v))}</title>
            </rect>
          );
        })}
      </svg>
      <div className="histogram-axis">
        <span>{startLabel}</span>
        <span>{hoverIdx !== null ? commas(Math.round(values[hoverIdx])) : `peak ${commas(Math.round(top))}`}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

export function BarChart({
  items,
  color = "var(--accent)",
  activeLabel,
  onSelect,
}: {
  items?: CountDTO[];
  color?: string;
  activeLabel?: string;
  onSelect?: (label: string) => void;
}) {
  if (!items || items.length === 0) {
    return <div className="dim" style={{ fontSize: 12.5 }}>Nothing yet</div>;
  }
  const top = Math.max(1, ...items.map((x) => x.n));
  return (
    <div className="bar-list">
      {items.map((item) => {
        const w = Math.max(2, (item.n / top) * 100);
        const active = activeLabel === item.label;
        const inner = (
          <>
            <span className="bar-label" title={item.label}>
              {item.label || "—"}
            </span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${w}%`, background: color, display: "block" }} />
            </span>
            <span className="bar-val">{commas(item.n)}</span>
          </>
        );
        if (onSelect) {
          return (
            <button
              key={item.label}
              type="button"
              className={`bar-item clickable${active ? " active" : ""}`}
              onClick={() => onSelect(item.label)}
            >
              {inner}
            </button>
          );
        }
        return (
          <div key={item.label} className="bar-item">
            {inner}
          </div>
        );
      })}
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="empty">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

export function ErrorNotice({ prefix, message }: { prefix?: string; message: string }) {
  return (
    <div className="notice-box bad">
      {prefix && <strong>{prefix}: </strong>}
      {message}
    </div>
  );
}

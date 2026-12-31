import { ReactNode, useCallback, useId, useState } from "react";
import { CountDTO, Level, WindowId } from "../types";
import { bucketTimeRange, commas, pct } from "../format";
import { IconAlertTriangle, IconCheck, IconClose, IconCopy, IconSearch } from "./Icons";

export function Dot({ level, pulse }: { level: Level; pulse?: boolean }) {
  return <span className={`dot ${level}${pulse ? " pulse" : ""}`} aria-hidden="true" />;
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

export function Badge({
  level = "none",
  dot,
  children,
  className = "",
}: {
  level?: Level | "accent";
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`badge ${level} ${className}`.trim()}>
      {dot && level !== "accent" && <Dot level={level} />}
      {children}
    </span>
  );
}

export function Card({
  title,
  sub,
  icon,
  actions,
  footer,
  flush,
  className = "",
  children,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`card ${className}`.trim()}>
      {(title || actions) && (
        <div className="card-head">
          <div className="card-title-group">
            {icon && <span className="card-icon">{icon}</span>}
            <div className="card-title-stack">
              {title && <h2 className="card-title">{title}</h2>}
              {sub && <span className="card-sub">{sub}</span>}
            </div>
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      <div className={`card-body${flush ? " flush" : ""}`}>{children}</div>
      {footer && <div className="card-foot">{footer}</div>}
    </section>
  );
}

export function usageTone(frac: number): "" | "warn" | "bad" {
  if (frac >= 0.9) return "bad";
  if (frac >= 0.75) return "warn";
  return "";
}

export function usageColor(frac: number, fallback = "var(--accent)"): string {
  if (frac >= 0.9) return "var(--bad)";
  if (frac >= 0.75) return "var(--warn)";
  return fallback;
}

export function RingGauge({
  frac,
  size = 76,
  strokeWidth = 7,
  color,
  label,
  sublabel,
}: {
  frac: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  label?: ReactNode;
  sublabel?: ReactNode;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped);
  const stroke = color ?? usageColor(clamped);

  return (
    <div className="ring-gauge" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--track-bg)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: "stroke-dashoffset 0.45s cubic-bezier(0.22, 1, 0.36, 1), stroke 0.2s ease" }}
        />
      </svg>
      <div className="ring-gauge-center">
        <span className="ring-gauge-val num">{label ?? pct(clamped)}</span>
        {sublabel && <span className="ring-gauge-sub">{sublabel}</span>}
      </div>
    </div>
  );
}

export function ProgressBar({
  frac,
  tone,
  height = 8,
}: {
  frac: number;
  tone?: "" | "warn" | "bad" | "info" | "ok";
  height?: number;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  const fillTone = tone ?? usageTone(clamped);
  return (
    <div className="progress-track" style={{ height }}>
      <div
        className={`progress-fill ${fillTone}`.trim()}
        style={{ width: `${(clamped * 100).toFixed(1)}%` }}
      />
    </div>
  );
}

export function GaugeRow({
  label,
  frac,
  tone,
  detail,
}: {
  label: string;
  frac: number;
  tone?: "" | "warn" | "bad" | "info" | "ok";
  detail?: ReactNode;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  return (
    <div className="gauge-row">
      <div className="gauge-head">
        <span className="gauge-label">{label}</span>
        <div className="gauge-meta">
          {detail && <span className="gauge-detail">{detail}</span>}
          <span className="gauge-pct num">{pct(clamped)}</span>
        </div>
      </div>
      <ProgressBar frac={clamped} tone={tone} />
    </div>
  );
}

export function Sparkline({
  values,
  maxValue = 0,
  color = "var(--accent)",
  width = 140,
  height = 32,
  responsive = false,
}: {
  values?: number[];
  maxValue?: number;
  color?: string;
  width?: number;
  height?: number;
  responsive?: boolean;
}) {
  const gradId = useId();
  if (!values || values.length < 2) {
    return <div className="sparkline-empty" style={{ height }} />;
  }
  let top = maxValue;
  if (top <= 0) {
    for (const v of values) if (v > top) top = v;
  }
  if (top <= 0) top = 1;
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - 3 - (Math.max(0, Math.min(top, v)) / top) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `0,${height} ${pts.join(" ")} ${width},${height}`;
  return (
    <svg
      className={`sparkline${responsive ? " responsive" : ""}`}
      width={responsive ? "100%" : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={responsive ? "none" : "xMidYMid meet"}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#${gradId})`} />
      <polyline
        points={pts.join(" ")}
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function TimeSeriesChart({
  values,
  color = "var(--accent)",
  windowId,
  startLabel,
  endLabel = "Now",
  unit = "requests",
  height = 148,
}: {
  values?: number[];
  color?: string;
  windowId?: WindowId;
  startLabel: string;
  endLabel?: string;
  unit?: string;
  height?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId();

  if (!values || values.length === 0 || !values.some((x) => x > 0)) {
    return (
      <div className="chart-empty">
        <span>No {unit} recorded in this time window</span>
      </div>
    );
  }

  let top = 0;
  let sum = 0;
  for (const v of values) {
    if (v > top) top = v;
    sum += v;
  }
  if (top <= 0) top = 1;

  const n = values.length;
  const vw = 720;
  const vh = height;
  const padTop = 10;
  const padBot = 6;
  const innerH = vh - padTop - padBot;
  const gap = Math.max(2, Math.min(5, Math.floor(vw / (n * 5))));
  const bw = Math.max(2, (vw - gap * (n - 1)) / n);

  const activeVal = hoverIdx !== null ? values[hoverIdx] : null;
  const activeTime =
    hoverIdx !== null && windowId ? bucketTimeRange(windowId, hoverIdx, n) : null;
  const midLabel =
    windowId === "1h"
      ? "30m ago"
      : windowId === "24h"
        ? "12h ago"
        : windowId === "7d"
          ? "3.5d ago"
          : windowId === "30d"
            ? "15d ago"
            : "Midpoint";

  return (
    <div className="ts-chart">
      <div className="ts-chart-meta">
        <div className="ts-chart-stat">
          {hoverIdx !== null && activeVal !== null ? (
            <>
              <span className="ts-chart-val num">{commas(Math.round(activeVal))}</span>
              <span className="ts-chart-unit">{unit}</span>
              {activeTime && <span className="ts-chart-time">· {activeTime}</span>}
            </>
          ) : (
            <>
              <span className="ts-chart-hint">Peak bucket</span>
              <span className="ts-chart-val-sm num">{commas(Math.round(top))}</span>
              <span className="ts-chart-time">· Avg {commas(Math.round(sum / n))} / bucket</span>
            </>
          )}
        </div>
        <span className="ts-chart-scale num">Max {commas(Math.round(top))}</span>
      </div>

      <div className="ts-chart-stage" onMouseLeave={() => setHoverIdx(null)}>
        <svg className="ts-chart-svg" viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.95" />
              <stop offset="100%" stopColor={color} stopOpacity="0.42" />
            </linearGradient>
          </defs>
          <line x1="0" y1={padTop} x2={vw} y2={padTop} stroke="var(--border)" strokeDasharray="3 4" strokeWidth="1" />
          <line
            x1="0"
            y1={padTop + innerH / 2}
            x2={vw}
            y2={padTop + innerH / 2}
            stroke="var(--border)"
            strokeDasharray="3 4"
            strokeWidth="1"
          />
          <line x1="0" y1={vh - padBot} x2={vw} y2={vh - padBot} stroke="var(--border)" strokeWidth="1" />

          {values.map((v, i) => {
            const h = v > 0 ? Math.max(3, (v / top) * innerH) : 1.5;
            const x = i * (bw + gap);
            const y = vh - padBot - h;
            const isHovered = hoverIdx === i;
            const dimmed = hoverIdx !== null && !isHovered;
            return (
              <g key={i}>
                <rect
                  x={Math.max(0, x - gap / 2)}
                  y={0}
                  width={bw + gap}
                  height={vh}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => setHoverIdx((cur) => (cur === i ? null : i))}
                />
                {isHovered && (
                  <rect
                    x={Math.max(0, x - 2)}
                    y={padTop}
                    width={bw + 4}
                    height={innerH}
                    rx={3}
                    fill="var(--surface-hover)"
                    opacity="0.55"
                    pointerEvents="none"
                  />
                )}
                <rect
                  x={x}
                  y={y}
                  width={bw}
                  height={h}
                  rx={Math.min(3, bw / 2)}
                  fill={v > 0 ? `url(#${gradId})` : "var(--border-strong)"}
                  opacity={dimmed ? 0.35 : v > 0 ? 1 : 0.45}
                  pointerEvents="none"
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div className="ts-chart-axis">
        <span>{startLabel}</span>
        <span>{midLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

export function BarChart({
  items,
  color = "var(--accent)",
  colorFor,
  activeLabel,
  onSelect,
}: {
  items?: CountDTO[];
  color?: string;
  colorFor?: (label: string) => string;
  activeLabel?: string;
  onSelect?: (label: string) => void;
}) {
  if (!items || items.length === 0) {
    return <div className="empty-inline">No data for this window</div>;
  }
  const top = Math.max(1, ...items.map((x) => x.n));
  const total = Math.max(1, items.reduce((acc, x) => acc + x.n, 0));

  return (
    <div className="dist-list">
      {items.map((item) => {
        const w = Math.max(2, (item.n / top) * 100);
        const sharePct = Math.round((item.n / total) * 100);
        const barColor = colorFor ? colorFor(item.label) : color;
        const active = activeLabel === item.label;
        const inner = (
          <>
            <div className="dist-row-top">
              <span className="dist-label" title={item.label}>
                {item.label || "—"}
              </span>
              <span className="dist-numbers num">
                <span className="dist-val">{commas(item.n)}</span>
                <span className="dist-pct">{sharePct}%</span>
              </span>
            </div>
            <div className="dist-track">
              <span className="dist-fill" style={{ width: `${w}%`, background: barColor }} />
            </div>
          </>
        );
        if (onSelect) {
          return (
            <button
              key={item.label}
              type="button"
              className={`dist-item clickable${active ? " active" : ""}`}
              onClick={() => onSelect(item.label)}
            >
              {inner}
            </button>
          );
        }
        return (
          <div key={item.label} className="dist-item">
            {inner}
          </div>
        );
      })}
    </div>
  );
}

export function CopyButton({
  value,
  label,
  className = "",
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!value) return;
      const done = () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      };
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(value).then(done).catch(() => {});
      } else {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        done();
      }
    },
    [value],
  );

  return (
    <button
      type="button"
      className={`copy-btn${copied ? " copied" : ""} ${className}`.trim()}
      onClick={handleCopy}
      title={copied ? "Copied!" : `Copy ${label || value}`}
      aria-label={copied ? "Copied" : `Copy ${label || value}`}
    >
      {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
      {label && <span>{copied ? "Copied" : label}</span>}
    </button>
  );
}

export function CopyCode({
  value,
  display,
  className = "",
}: {
  value: string;
  display?: string;
  className?: string;
}) {
  if (!value) return <span className="dim">—</span>;
  return (
    <span className={`copy-code ${className}`.trim()}>
      <code className="mono" title={value}>
        {display ?? value}
      </code>
      <CopyButton value={value} />
    </span>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Filter…",
  inputRef,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
}) {
  return (
    <div className={`search-field ${className}`.trim()}>
      <IconSearch size={14} className="search-field-icon" />
      <input
        ref={inputRef}
        type="text"
        className="search-field-input"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
      />
      {value && (
        <button
          type="button"
          className="search-field-clear"
          onClick={() => onChange("")}
          aria-label="Clear filter"
        >
          <IconClose size={12} />
        </button>
      )}
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="state-block">
      <Spinner size={18} />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-state-icon">{icon}</div>}
      <div className="empty-state-title">{title}</div>
      {description && <div className="empty-state-desc">{description}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

export function ErrorNotice({ prefix, message }: { prefix?: string; message: string }) {
  return (
    <div className="notice-box bad" role="alert">
      <IconAlertTriangle size={16} className="notice-icon" />
      <div>
        {prefix && <strong>{prefix}: </strong>}
        {message}
      </div>
    </div>
  );
}

import { Level, WindowId } from "./types";

export function size(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1000) return `${Math.round(n)} B`;
  const units = ["kB", "MB", "GB", "TB", "PB"];
  let v = n / 1000;
  let i = 0;
  while (v >= 999.5 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  if (v >= 99.5) return `${v.toFixed(0)} ${units[i]}`;
  if (v >= 9.95) return `${v.toFixed(1)} ${units[i]}`;
  return `${v.toFixed(2)} ${units[i]}`;
}

export function sizeOr(n: number): string {
  return n > 0 ? size(n) : "—";
}

export function pair(used: number, total: number): string {
  const a = size(used);
  const b = size(total);
  const ua = a.slice(a.lastIndexOf(" ") + 1);
  const ub = b.slice(b.lastIndexOf(" ") + 1);
  if (ua === ub) {
    return `${a.slice(0, a.length - ua.length - 1)} / ${b}`;
  }
  return `${a} / ${b}`;
}

export function rate(bytesPerSec: number): string {
  return `${size(Math.max(0, bytesPerSec))}/s`;
}

export function pct(f: number): string {
  return `${Math.round(Math.max(0, f * 100))}%`;
}

export function share(part: number, whole: number): number {
  return whole > 0 ? part / whole : 0;
}

export function commas(n: number): string {
  return Math.trunc(n).toLocaleString("en-US");
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${commas(n)} ${many}`;
}

export function spanSec(sec: number): string {
  const d = Math.abs(sec);
  if (d < 60) return `${Math.floor(d)}s`;
  if (d < 3600) return `${Math.floor(d / 60)}m`;
  if (d < 86400) {
    const h = Math.floor(d / 3600);
    const m = Math.floor((d % 3600) / 60);
    return m > 0 && h < 10 ? `${h}h ${m}m` : `${h}h`;
  }
  const days = Math.floor(d / 86400);
  const h = Math.floor((d % 86400) / 3600);
  return h > 0 && days < 10 ? `${days}d ${h}h` : `${days}d`;
}

export function elapsedMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x: number) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function ago(iso?: string): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "never";
  const diff = (Date.now() - t) / 1000;
  if (diff < 10) return "just now";
  return `${spanSec(diff)} ago`;
}

export function until(iso?: string): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "—";
  const diff = (t - Date.now()) / 1000;
  if (diff <= 0) return "due now";
  return `in ${spanSec(diff)}`;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

const daysShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function clock(iso?: string): string {
  if (!iso) return "—";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "—";
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(t, now)) return `Today, ${hhmm(t)}`;
  if (sameDay(t, tomorrow)) return `Tomorrow, ${hhmm(t)}`;
  if (sameDay(t, yesterday)) return `Yesterday, ${hhmm(t)}`;
  if (Math.abs(t.getTime() - now.getTime()) < 6 * 86400_000) {
    return `${daysShort[t.getDay()]}, ${hhmm(t)}`;
  }
  if (t.getFullYear() === now.getFullYear()) {
    return `${monthsShort[t.getMonth()]} ${t.getDate()}, ${hhmm(t)}`;
  }
  return `${monthsShort[t.getMonth()]} ${t.getDate()}, ${t.getFullYear()}`;
}

export function stamp(iso?: string): string {
  if (!iso) return "—";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "—";
  const now = new Date();
  if (t.getFullYear() === now.getFullYear()) {
    return `${monthsShort[t.getMonth()]} ${t.getDate()}, ${hhmm(t)}`;
  }
  return `${monthsShort[t.getMonth()]} ${t.getDate()}, ${t.getFullYear()} ${hhmm(t)}`;
}

export function logStamp(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const now = new Date();
  if (sameDay(t, now)) {
    return `${hhmm(t)}:${String(t.getSeconds()).padStart(2, "0")}`;
  }
  return `${monthsShort[t.getMonth()]} ${t.getDate()} ${hhmm(t)}`;
}

export function alertTime(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  return sameDay(t, new Date()) ? hhmm(t) : `${monthsShort[t.getMonth()]} ${t.getDate()}`;
}

export function linkSpeed(mbps: number): string {
  if (mbps <= 0) return "—";
  if (mbps >= 1000 && mbps % 1000 === 0) return `${mbps / 1000} Gb/s`;
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(1)} Gb/s`;
  return `${mbps} Mb/s`;
}

export function initials(name?: string, login?: string): string {
  const raw = (name || login || "").trim();
  if (!raw) return "TS";
  const parts = raw.split(/[\s.@_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return raw.slice(0, 2).toUpperCase();
}

export function httpStatusLevel(codeOrLabel: number | string): Level {
  const n = typeof codeOrLabel === "number" ? codeOrLabel : Number.parseInt(String(codeOrLabel), 10);
  if (!Number.isFinite(n)) return "info";
  if (n >= 500) return "bad";
  if (n >= 400) return "warn";
  if (n >= 300) return "info";
  if (n >= 200) return "ok";
  return "none";
}

export function windowDurationMs(win: WindowId): number {
  switch (win) {
    case "1h":
      return 3600_000;
    case "7d":
      return 7 * 86400_000;
    case "30d":
      return 30 * 86400_000;
    default:
      return 86400_000;
  }
}

export function bucketTimeRange(win: WindowId, idx: number, total: number): string {
  if (total <= 0) return "";
  const dur = windowDurationMs(win);
  const step = dur / total;
  const endAgoSec = Math.max(0, ((total - 1 - idx) * step) / 1000);
  const startAgoSec = Math.max(0, ((total - idx) * step) / 1000);
  if (endAgoSec < 60) return `${spanSec(startAgoSec)} ago – now`;
  return `${spanSec(startAgoSec)} – ${spanSec(endAgoSec)} ago`;
}

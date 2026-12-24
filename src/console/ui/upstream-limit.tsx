import type { ReactNode } from "react";
import { formatOperatorInstant } from "../format";

/** How every page words and lays out a limit ChatGPT reports. */

export function reported(value: string | null | undefined, labels: Readonly<Record<string, string>>): string | null {
  if (value == null) return null;
  return Object.hasOwn(labels, value) ? labels[value] ?? value : value;
}
export function planName(value: string | null): string | null {
  return reported(value, { free: "免费版", go: "Go", plus: "Plus", pro: "Pro", team: "团队版", business: "商业版", enterprise: "企业版", edu: "教育版" });
}
/** A limit beside the plan's own, by the name ChatGPT gives it. */
export function limitName(value: string): string { return reported(value, { "Code review": "代码审查" }) ?? value; }
export function percent(value: number): string { return `${Math.round(value * 10) / 10}%`; }
export function duration(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  const minutes = Math.max(0, Math.floor(value / 60));
  if (minutes < 1) return `${Math.max(0, Math.floor(value))} 秒`;
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60); const days = Math.floor(hours / 24);
  return days > 0 ? `${days} 天 ${hours % 24} 小时` : `${hours} 小时 ${minutes % 60} 分钟`;
}
export function instant(value: string | number | null | undefined): ReactNode {
  if (value == null) return null;
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{formatOperatorInstant(date.toISOString())}</time>;
}
/** A window named by its length, otherwise by its place. */
export function windowName(seconds: number | null, fallback: string): string {
  const length = windowLength(seconds);
  return length ? `${length}窗口` : fallback;
}
/** "5 小时", "7 天"; null when the length is not a whole number of either. */
export function windowLength(seconds: number | null): string | null {
  if (seconds && seconds % 86_400 === 0) return `${seconds / 86_400} 天`;
  if (seconds && seconds % 3_600 === 0) return `${seconds / 3_600} 小时`;
  return null;
}
/** Only the reported parts of a reset: how long until it, and when. */
export function Reset({ after, at }: { readonly after: number | null | undefined; readonly at: string | number | null | undefined }) {
  const wait = duration(after); const when = instant(at);
  if (!wait && !when) return null;
  return <span className="caption">{wait ? `${wait}后重置` : "重置"}{when ? <> · {when}</> : null}</span>;
}

export function Stat({ label, children, ...attributes }: { readonly label: ReactNode; readonly children: ReactNode; readonly [hook: `data-${string}`]: string }) {
  return <div className="upstream-stat" {...attributes}><span className="caption">{label}</span>{children}</div>;
}

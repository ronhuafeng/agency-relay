import type { TimelineDay, TimelineRow } from "../timeline-rows";
import { Icon, type IconName } from "./icon";

const KIND_LABEL: Record<TimelineRow["kind"], string> = { change: "变更", system: "系统", probe: "连接测试", denials: "被拒", requests: "请求" };
const TONE_ICON: Record<"ok" | "bad" | "warn" | "no", IconName> = { ok: "check", bad: "close", warn: "attention", no: "unavailable" };

/** A state word with its glyph; the word carries the meaning, the color only repeats it. */
export function StateWord({ tone, label }: { readonly tone: "ok" | "bad" | "warn" | "no"; readonly label: string }) {
  return <span className="state-word" data-tone={tone}><Icon name={TONE_ICON[tone]} />{label}</span>;
}

function Row({ row, selected, entryHref, compact = false }: { readonly row: TimelineRow; readonly selected: boolean; readonly entryHref?: (id: string) => string; readonly compact?: boolean }) {
  const title = row.entryId && entryHref ? <a href={entryHref(row.entryId)} data-dashboard-link="">{row.title}</a> : row.title;
  return <li className="timeline-row" data-action={row.action ?? undefined} data-merged={row.merged ? "true" : undefined} aria-current={selected ? "true" : undefined}>
    <time dateTime={row.at}>{compact ? row.when : row.time}</time>
    <span className="timeline-glyph" role="img" aria-label={KIND_LABEL[row.kind]}><Icon name={row.icon} /></span>
    <div className="timeline-body"><p>{title}</p>{row.caption ? <p className="caption">{row.caption}</p> : null}</div>
    {compact ? null : row.status ? <StateWord {...row.status} /> : row.link ? <a className="text-link" href={row.link.href} data-dashboard-link="">{row.link.label}</a> : <span />}
  </li>;
}

/**
 * Records under UTC day headings. Without day headings (`flat`) a short list of the latest records
 * sits inside another task, such as the inbox's recent changes.
 */
export function TimelineList({ days, selectedId, entryHref, flat = false, empty }: {
  readonly days: readonly TimelineDay[];
  readonly selectedId?: string | null;
  readonly entryHref?: (id: string) => string;
  readonly flat?: boolean;
  readonly empty: string;
}) {
  if (!days.some(day => day.rows.length)) return <p className="timeline-empty" data-empty="none">{empty}</p>;
  if (flat) return <ol className="timeline-list" data-compact="true">{days.flatMap(day => day.rows).map(row => <Row key={row.key} row={row} selected={false} entryHref={entryHref} compact />)}</ol>;
  return <>{days.map(day => <section key={day.label} aria-label={day.label}>
    <h3 className="timeline-day">{day.label}</h3>
    <ol className="timeline-list">{day.rows.map(row => <Row key={row.key} row={row} selected={row.entryId !== null && row.entryId === selectedId} entryHref={entryHref} />)}</ol>
  </section>)}</>;
}

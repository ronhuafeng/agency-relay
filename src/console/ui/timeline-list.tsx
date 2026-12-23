import type { TimelinePageModel } from "../timeline-data";
import type { TimelineDay, TimelineRow } from "../timeline-rows";
import { TIMELINE_KIND_LABEL, type TimelineKind } from "../timeline-location";
import { formatNumber } from "../format";
import { Icon } from "./icon";
import { StateWord } from "./state-word";

const KIND_LABEL: Record<TimelineRow["kind"], string> = { change: "变更", system: "系统", probe: "连接测试", denials: "被拒", requests: "请求" };

/** The id of an entry's own link, which closing the entry's detail returns to. */
export const entryAnchor = (id: string) => `entry-${id}`;

function Row({ row, selected, inPage = false, entryHref, compact = false }: { readonly row: TimelineRow; readonly selected: boolean; readonly inPage?: boolean; readonly entryHref?: (id: string) => string; readonly compact?: boolean }) {
  const title = row.entryId && entryHref ? <a id={inPage ? entryAnchor(row.entryId) : undefined} href={entryHref(row.entryId)} data-dashboard-link="" data-task-link={inPage ? "" : undefined} data-row-link="">{row.title}</a> : row.title;
  return <li className="timeline-row" data-action={row.action ?? undefined} data-merged={row.merged ? "true" : undefined} aria-current={selected ? "true" : undefined}>
    <time dateTime={row.at}>{compact ? row.when : row.time}</time>
    <span className="timeline-glyph" role="img" aria-label={KIND_LABEL[row.kind]}><Icon name={row.icon} /></span>
    <div className="timeline-body"><p>{title}</p>{row.caption ? <p className="caption">{row.caption}</p> : null}</div>
    {compact ? null : row.status ? <StateWord {...row.status} /> : row.link ? <a className="text-link" href={row.link.href} data-dashboard-link="" data-row-link="">{row.link.label}</a> : <span />}
  </li>;
}

/**
 * Records under UTC day headings. Without day headings (`flat`) a short list of the latest records
 * sits inside another task, such as the inbox's recent changes. With `selectedId` (null when nothing
 * is selected) the entries open beside the list, on the same page.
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
    <ol className="timeline-list">{day.rows.map(row => <Row key={row.key} row={row} selected={row.entryId !== null && row.entryId === selectedId} inPage={selectedId !== undefined} entryHref={entryHref} />)}</ol>
  </section>)}</>;
}

/** A record type to filter a timeline by, with how many records it holds; one that was not read shows no number. */
export function TimelineKindChip({ kind, href, current, timeline: { totals, more } }: { readonly kind: TimelineKind; readonly href: string; readonly current: boolean; readonly timeline: Pick<TimelinePageModel, "more" | "totals"> }) {
  const total = totals[kind];
  return <a href={href} data-dashboard-link="" aria-current={current ? "true" : undefined}>{TIMELINE_KIND_LABEL[kind]}{total === null ? null
    : <> <b>{kind === "denials" && total ? "至少 " : ""}{formatNumber(total)}{(kind === "change" || kind === "probe") && more[kind] ? "+" : ""}</b></>}</a>;
}

/** Which ledgers were cut at the latest records, for the foot of a timeline; empty when none was. */
export function timelineCut({ more, totals }: Pick<TimelinePageModel, "more" | "totals">): string {
  const cut = [more.change ? `${formatNumber(totals.change!)} 条变更` : "", more.probe ? `${formatNumber(totals.probe!)} 次连接测试` : ""].filter(Boolean);
  return cut.length ? `只列出最近 ${cut.join("、")}。` : "";
}

/** The address names an entry the filtered window does not hold; the wider one is searched without the kind filter. */
export function TimelineEntryMissing({ widerHref }: { readonly widerHref: string | null }) {
  return <p className="span-12 member-filter-note" role="status" data-timeline-entry="missing">当前筛选下没有所选记录。{widerHref ? <a className="text-link" href={widerHref} data-dashboard-link="">在更长时段里查找</a> : null}</p>;
}

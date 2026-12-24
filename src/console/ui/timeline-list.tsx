import { Fragment, type ReactNode } from "react";
import type { TimelineFact, TimelinePageModel } from "../timeline-data";
import type { TimelineDay, TimelineRow } from "../timeline-rows";
import { TIMELINE_KIND_LABEL, type TimelineKind } from "../timeline-location";
import { formatNumber } from "../format";
import { SECTION } from "../sections";
import { DashLink, TaskLink } from "./chrome";
import { Icon } from "./icon";
import type { Choice } from "./page-parts";
import { StateWord } from "./state-word";

/** The id of an entry's own link, which closing the entry's detail returns to. */
export const entryAnchor = (id: string) => `entry-${id}`;

/** A sentence that wraps between its clauses before it wraps inside one. */
function Clauses({ text }: { readonly text: string }) {
  const clauses = text.split(/(?<=，)/);
  return clauses.length < 2 ? text : clauses.map((clause, index) => <span key={index} className="clause">{clause}</span>);
}

type EntryHref = (id: string) => string;

/** What happened, as the link that opens the entry when it has one; an exception takes its colour. */
function Title({ row, inPage, entryHref }: { readonly row: TimelineRow; readonly inPage: boolean; readonly entryHref?: EntryHref }) {
  const className = row.tone ? `state ${row.tone}` : undefined, text = <Clauses text={row.title} />;
  return row.entryId && entryHref
    ? <a id={inPage ? entryAnchor(row.entryId) : undefined} className={className} href={entryHref(row.entryId)} data-dashboard-link="" data-task-link={inPage ? "" : undefined} data-row-link="">{text}</a>
    : <span className={className}>{text}</span>;
}

/** Changes that one line can hold: made in one minute, with the same words beside them. An exception stands alone. */
function bursts(rows: readonly TimelineRow[]): TimelineRow[][] {
  const groups: TimelineRow[][] = [];
  for (const row of rows) {
    const last = groups.at(-1)?.[0];
    if (last && row.kind === "change" && last.kind === "change" && !row.tone && !last.tone && row.time === last.time && row.caption === last.caption) groups.at(-1)!.push(row);
    else groups.push([row]);
  }
  return groups;
}

/**
 * Records under UTC day headings: a day's requests stand in its heading, its events under it. With
 * `selectedId` (null when nothing is selected) the entries open beside the list, on the same page.
 * `flat`: a short list of the latest records inside another task, such as the inbox's recent changes.
 */
export function TimelineList({ days, selectedId, entryHref, flat = false, empty }: {
  readonly days: readonly TimelineDay[];
  readonly selectedId?: string | null;
  readonly entryHref?: EntryHref;
  readonly flat?: boolean;
  readonly empty: string;
}) {
  if (!days.some(day => day.requests || day.rows.length)) return <div className="sheet-body"><p className="quiet" data-empty="none">{empty}</p></div>;
  if (flat) return <ol className="log">{days.flatMap(day => day.rows).map(row => <li key={row.key} data-record-kind={row.kind} data-action={row.action ?? undefined}>
    <time dateTime={row.at}>{row.when}</time>
    <Icon name={row.icon} />
    <div><p>{row.link ? <DashLink href={row.link.href} aria-label={`${row.title}，${row.link.label}`}>{row.title}</DashLink> : row.title}</p>{row.caption ? <p className="sub">{row.caption}</p> : null}</div>
  </li>)}</ol>;
  const inPage = selectedId !== undefined, Heading = inPage ? "h2" : "h3";
  const hooks = (row: TimelineRow) => ({ "data-record-kind": row.kind, "data-action": row.action ?? undefined, "aria-current": row.entryId !== null && row.entryId === selectedId ? "true" as const : undefined });
  return <>{days.map(({ label, requests, rows }) => <section key={label}>
    <div className="day-line">
      <Heading>{label}</Heading>
      {requests ? <p data-day-requests="">
        {requests.link ? <DashLink className="link" href={requests.link.href} aria-label={`${requests.text}，${requests.link.label}`}><Clauses text={requests.text} /></DashLink> : <span><Clauses text={requests.text} /></span>}
        {requests.services ? <span className="sub">{requests.services}</span> : null}
      </p> : null}
    </div>
    {rows.length ? <ol className="log">{bursts(rows).map(group => {
      const [row] = group as [TimelineRow], single = group.length === 1;
      return <li key={row.key} className={single ? undefined : "burst"} data-tone={row.tone ?? undefined} {...(single ? hooks(row) : {})}>
        <time dateTime={row.at}>{row.time}</time>
        <Icon name={row.icon} />
        <div className="event">
          {single ? <p><Title row={row} inPage={inPage} entryHref={entryHref} /></p>
            : <div>{group.map(change => <p key={change.key} {...hooks(change)}><Title row={change} inPage={inPage} entryHref={entryHref} /></p>)}</div>}
          {row.caption ? <p className="sub">{row.caption}</p> : null}
        </div>
      </li>;
    })}</ol> : null}
  </section>)}</>;
}

/** The record kinds to filter a timeline by, each with how many it holds; one that was not read shows no number. */
export function kindFilters<K extends TimelineKind>(kinds: readonly K[], current: K | null, href: (kind: K | null) => string, { totals, more }: Pick<TimelinePageModel, "more" | "totals">): Choice[] {
  const count = (kind: K) => {
    const total = totals[kind];
    return total === null ? null : `${kind === "denials" && total ? "至少 " : ""}${formatNumber(total)}${more[kind as "change" | "probe"] ? "+" : ""}`;
  };
  return [{ label: "全部", href: href(null), current: current === null }, ...kinds.map(kind => ({ id: kind, label: TIMELINE_KIND_LABEL[kind], href: href(kind), current: kind === current, count: count(kind) }))];
}

/** Which ledgers were cut at the latest records, for the foot of a timeline; empty when none was. */
export function timelineCut({ more, totals }: Pick<TimelinePageModel, "more" | "totals">): string {
  const cut = [more.change ? `${formatNumber(totals.change!)} 条变更` : "", more.probe ? `${formatNumber(totals.probe!)} 次连接测试` : ""].filter(Boolean);
  return cut.length ? `只列出最近 ${cut.join("、")}。` : "";
}

/** The address names an entry the filtered window does not hold; the wider one is searched without the kind filter. */
export function TimelineEntryMissing({ widerHref }: { readonly widerHref: string | null }) {
  return <p className="note" role="status" data-timeline-entry="missing">当前筛选下没有所选记录。{widerHref ? <DashLink href={widerHref}>在更长时段里查找</DashLink> : null}</p>;
}

/** The opened entry, beside the list on a wide screen and above it on a phone. */
export function EntryPanel({ titleId, title, closeHref, reason, children }: { readonly titleId: string; readonly title: string; readonly closeHref: string; readonly reason?: string; readonly children: ReactNode }) {
  return <aside className="sheet entry-panel" id={SECTION.timelineDetail} tabIndex={-1} aria-labelledby={titleId} data-denial-reason={reason}>
    <div className="sheet-head"><h2 id={titleId}>{title}</h2><TaskLink className="link nowrap" href={closeHref} data-task-close="">关闭</TaskLink></div>
    <div className="sheet-body">{children}</div>
  </aside>;
}

export function EntryFacts({ facts }: { readonly facts: readonly TimelineFact[] }) {
  return <dl className="pairs">{facts.map(({ label, values }) => <Fragment key={label}><dt>{label}</dt><dd>{values.map(({ text, href, tone, technical }) => <div key={href ?? text}>
    {href ? <DashLink className="link" href={href}>{text}</DashLink> : tone ? <StateWord tone={tone} label={text} /> : technical ? <span className="mono">{text}</span> : text}
  </div>)}</dd></Fragment>)}</dl>;
}

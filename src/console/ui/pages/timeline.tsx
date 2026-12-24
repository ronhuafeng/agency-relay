import type { TimelinePageModel } from "../../timeline-data";
import { TIMELINE_KINDS, TIMELINE_WINDOW_LABEL as WINDOW_LABEL, TIMELINE_WINDOWS, WIDER_TIMELINE_WINDOW as WIDER, type TimelineKind, type TimelineWindow } from "../../timeline-location";
import { spaceMixed } from "../../format";
import { DashLink } from "../chrome";
import { adminHref } from "../href";
import { Crumb } from "../crumb";
import { Filters, PageHead, Segment } from "../page-parts";
import { SECTION } from "../../sections";
import { entryAnchor, EntryFacts, EntryPanel, kindFilters, TimelineEntryMissing, TimelineList, timelineCut } from "../timeline-list";

/** Whose timeline this is: the object by the name its records use. */
function pageTitle({ subject, subjectLabel }: TimelinePageModel): string {
  if (!subject) return "时间线";
  if (subjectLabel === null) return "没有这个对象";
  return spaceMixed(`${subject[0] === "api_key" ? `密钥「${subjectLabel}」` : subjectLabel}的时间线`);
}

export function TimelinePage({ timeline }: { readonly timeline: TimelinePageModel }) {
  const { kind, window, selection } = timeline;
  const subject = timeline.subject ? `${timeline.subject[0]}:${timeline.subject[1]}` : null;
  /** Only changes are kept for all time, so that window belongs to their filter: another kind reads the longest window it has. */
  const href = (changes: { kind?: TimelineKind | null; window?: TimelineWindow; entry?: string }) => {
    const nextKind = changes.window === "all" ? "change" : changes.kind === undefined ? kind : changes.kind;
    const nextWindow = changes.window ?? (window === "all" && nextKind !== "change" ? "30d" : window);
    return adminHref("timeline", { subject, kind_filter: nextKind, window: nextWindow === "7d" ? null : nextWindow, entry: changes.entry ?? null });
  };
  const next = WIDER[window];
  // Past the request window only changes remain.
  const wider = next === "all" && kind !== null && kind !== "change" ? undefined : next;
  const cut = timelineCut(timeline);
  const foot = window === "all" ? cut : `${cut}变更长期保留，请求、被拒和连接测试保留 ${timeline.retentionDays} 天。`;
  const sheet = <section className="sheet" aria-label="记录">
    <TimelineList days={timeline.days} selectedId={selection?.id ?? null} entryHref={id => `${href({ entry: id })}#${SECTION.timelineDetail}`}
      empty={window === "all" ? "还没有记录到变更。" : `${WINDOW_LABEL[window]}内没有记录。`} />
    {foot ? <div className="sheet-foot"><p>{foot}</p>{wider ? <DashLink className="link" href={href({ window: wider })}>更早的记录</DashLink> : null}</div> : null}
  </section>;
  const head = <>
    {subject ? <Crumb steps={[{ label: "时间线", href: adminHref("timeline", { kind_filter: kind, window: window === "7d" ? null : window }) }]} /> : null}
    <PageHead title={pageTitle(timeline)} />
  </>;
  // Nothing to filter: the address names no object, and no record names it either.
  if (subject && timeline.subjectLabel === null && !timeline.days.length) return <>{head}<p className="note">地址里的对象不存在，也没有它的记录。</p></>;
  return <>
    {head}
    <div className="toolbar">
      <Filters label="类型" options={kindFilters(TIMELINE_KINDS, kind, next => href({ kind: next }), timeline)} />
      <div className="end"><Segment label="时段" options={TIMELINE_WINDOWS.filter(candidate => candidate !== "all" || kind === "change")
        .map(candidate => ({ label: WINDOW_LABEL[candidate], href: href({ window: candidate }), current: window === candidate }))} /></div>
    </div>
    {timeline.entry && !selection ? <TimelineEntryMissing widerHref={next ? href({ kind: null, window: next, entry: timeline.entry }) : null} /> : null}
    {selection ? <div className="with-entry">
      {sheet}
      <EntryPanel titleId="timeline-entry" title={selection.title} closeHref={`${href({})}#${entryAnchor(selection.id)}`}><EntryFacts facts={selection.facts} /></EntryPanel>
    </div> : sheet}
  </>;
}

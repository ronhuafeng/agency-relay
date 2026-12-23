import { Fragment } from "react";
import { formatNumber } from "../../format";
import { subjectKindLabel, type TimelinePageModel } from "../../timeline-data";
import { TIMELINE_KIND_LABEL as KIND_LABEL, TIMELINE_KINDS, TIMELINE_WINDOW_LABEL as WINDOW_LABEL, TIMELINE_WINDOWS, WIDER_TIMELINE_WINDOW as WIDER, type TimelineKind, type TimelineWindow } from "../../timeline-location";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { SECTION } from "../../sections";
import { TaskClose } from "../task-workspace";
import { entryAnchor, TimelineEntryMissing, TimelineList, timelineCut } from "../timeline-list";

export function TimelinePage({ timeline }: { readonly timeline: TimelinePageModel }) {
  const subject = timeline.subject ? `${timeline.subject[0]}:${timeline.subject[1]}` : null;
  const href = (changes: { kind_filter?: TimelineKind | null; window?: TimelineWindow; entry?: string | null; subject?: string | null }) => {
    const window = changes.window ?? timeline.window;
    const kind = changes.kind_filter === undefined ? timeline.kind : changes.kind_filter;
    return adminHref("timeline", {
      subject: changes.subject === undefined ? subject : changes.subject,
      // 全部变更 lists changes only.
      kind_filter: window === "all" && kind !== "change" ? null : kind,
      window: window === "7d" ? null : window,
      entry: changes.entry ?? null
    });
  };
  const allChanges = timeline.window === "all";
  const counts: Record<TimelineKind, string> = {
    change: `${formatNumber(timeline.totals.change)}${timeline.more.change ? "+" : ""}`, requests: formatNumber(timeline.totals.requests),
    denials: timeline.totals.denials ? `至少 ${formatNumber(timeline.totals.denials)}` : "0", probe: `${formatNumber(timeline.totals.probe)}${timeline.more.probe ? "+" : ""}`
  };
  const wider = WIDER[timeline.window];
  const selection = timeline.selection;
  return <>
    <div className="page-grid">
      <div className="timeline-filters span-12">
        {timeline.subject ? <div className="timeline-subject">
          <span className="caption">{subjectKindLabel(timeline.subject[0])}</span>
          <p><strong>{timeline.subjectLabel ?? "没有这个对象"}</strong><a className="text-link" href={href({ subject: null })} data-dashboard-link="">查看全部对象</a></p>
        </div> : null}
        <nav className="chip-group" aria-label="类型">
          <a href={href({ kind_filter: null })} data-dashboard-link="" aria-current={timeline.kind === null ? "true" : undefined}>全部</a>
          {TIMELINE_KINDS.map(kind => allChanges && kind !== "change" ? null :
            <a key={kind} href={href({ kind_filter: kind })} data-dashboard-link="" aria-current={timeline.kind === kind ? "true" : undefined}>{KIND_LABEL[kind]} <b>{counts[kind]}</b></a>)}
        </nav>
        <nav className="segmented" aria-label="时段">{TIMELINE_WINDOWS.map(window => <a key={window} href={href({ window })} data-dashboard-link="" aria-current={timeline.window === window ? "true" : undefined}>{WINDOW_LABEL[window]}</a>)}</nav>
      </div>
      {timeline.entry && !selection ? <TimelineEntryMissing widerHref={wider ? href({ kind_filter: null, window: wider, entry: timeline.entry }) : null} /> : null}
      <section className={`sheet ${selection ? "span-8" : "span-12"}`} aria-label="记录">
        <TimelineList days={timeline.days} selectedId={selection?.id ?? null} entryHref={id => `${href({ entry: id })}#${SECTION.timelineDetail}`}
          empty={allChanges ? "还没有记录到变更。" : `${WINDOW_LABEL[timeline.window]}内没有记录。`} />
        <div className="sheet-foot">
          <span className="caption">{timelineCut(timeline)}{`变更长期保留；请求、被拒和连接测试保留 ${timeline.retentionDays} 天。`}</span>
          {wider ? <a className="text-link" href={href({ window: wider })} data-dashboard-link="">更早的记录<Icon name="arrow" /></a> : null}
        </div>
      </section>
      {selection ? <aside className="sheet span-4 timeline-selection" id={SECTION.timelineDetail} tabIndex={-1} aria-labelledby="timeline-entry">
        <div className="sheet-head"><h2 id="timeline-entry">{selection.title}</h2><TaskClose href={`${href({ entry: null })}#${entryAnchor(selection.id)}`}/></div>
        <div className="sheet-pad"><dl className="fact-list">{selection.facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd className={label === "记录 ID" ? "technical" : undefined}>{value}</dd></Fragment>)}</dl></div>
        {selection.objects.length ? <>
          <div className="sheet-head"><h3>涉及</h3></div>
          <ul className="value-rows">{selection.objects.map(object => <li key={`${object.type}:${object.label}`}>
            <span className="two-line">{object.href ? <a href={object.href} data-dashboard-link="">{object.label}</a> : <span>{object.label}</span>}<span className="caption">{subjectKindLabel(object.type)}</span></span>
          </li>)}</ul>
        </> : null}
      </aside> : null}
    </div>
  </>;
}

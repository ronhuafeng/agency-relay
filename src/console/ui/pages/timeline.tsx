import { Fragment } from "react";
import { TIMELINE_KINDS, TIMELINE_WINDOWS, type TimelineWindow } from "../../admin-location";
import { formatNumber } from "../../format";
import { subjectKindLabel, type TimelinePageModel } from "../../timeline-data";
import type { TimelineKind } from "../../../timeline/timeline";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { TimelineList } from "../timeline-list";

const WINDOW_LABEL: Record<TimelineWindow, string> = { "1d": "1 天", "7d": "7 天", "30d": "30 天", all: "全部变更" };
const KIND_LABEL: Record<TimelineKind, string> = { change: "变更", requests: "请求", denials: "被拒", probe: "连接测试" };
/** The next wider window, for reading further back. */
const WIDER: Partial<Record<TimelineWindow, TimelineWindow>> = { "1d": "7d", "7d": "30d", "30d": "all" };

export function TimelinePage({ timeline }: { readonly timeline: TimelinePageModel }) {
  const subject = timeline.subject ? `${timeline.subject[0]}:${timeline.subject[1]}` : null;
  const href = (changes: { kind_filter?: string | null; window?: TimelineWindow; entry?: string | null; subject?: string | null }) => adminHref("timeline", {
    subject: changes.subject === undefined ? subject : changes.subject,
    kind_filter: changes.kind_filter === undefined ? timeline.kind : changes.kind_filter,
    window: changes.window ?? (timeline.window === "7d" ? null : timeline.window) ?? undefined,
    entry: changes.entry ?? null
  });
  const allChanges = timeline.window === "all";
  const counts: Record<TimelineKind, string> = {
    change: formatNumber(timeline.totals.change), requests: formatNumber(timeline.totals.requests),
    denials: timeline.totals.denials ? `至少 ${formatNumber(timeline.totals.denials)}` : "0", probe: formatNumber(timeline.totals.probe)
  };
  const wider = WIDER[timeline.window];
  const selection = timeline.selection;
  return <>
    <p className="page-intro">谁在什么时候改了什么，以及它前后的请求和被拒。四类记录按对象和时间合并读取。</p>
    <div className="page-grid">
      <div className="timeline-filters span-12">
        {timeline.subject ? <div className="timeline-subject">
          <span className="caption">{subjectKindLabel(timeline.subject[0])}</span>
          <p><strong>{timeline.subjectLabel ?? "已删除的对象"}</strong><a className="text-link" href={href({ subject: null })} data-dashboard-link="">查看全部对象</a></p>
        </div> : null}
        <nav className="chip-group" aria-label="类型">
          <a href={href({ kind_filter: null })} data-dashboard-link="" aria-current={timeline.kind === null ? "true" : undefined}>全部</a>
          {TIMELINE_KINDS.map(kind => allChanges && kind !== "change" ? null :
            <a key={kind} href={href({ kind_filter: kind })} data-dashboard-link="" aria-current={timeline.kind === kind ? "true" : undefined}>{KIND_LABEL[kind]} <b>{counts[kind]}</b></a>)}
        </nav>
        <nav className="segmented" aria-label="时段">{TIMELINE_WINDOWS.map(window => <a key={window} href={href({ window })} data-dashboard-link="" aria-current={timeline.window === window ? "true" : undefined}>{WINDOW_LABEL[window]}</a>)}</nav>
      </div>
      <section className={`sheet ${selection ? "span-8" : "span-12"}`} aria-label="记录">
        <TimelineList days={timeline.days} selectedId={selection?.id ?? null} entryHref={id => href({ entry: id })}
          empty={allChanges ? "还没有记录到变更。" : `${WINDOW_LABEL[timeline.window]}内没有记录。`} />
        <div className="sheet-foot">
          <span className="caption">{allChanges ? `全部变更永久保留${timeline.retentionDays ? `；请求、被拒和连接测试保留 ${timeline.retentionDays} 天` : ""}。` : "请求和被拒按原因与时段合并成一行；变更和连接测试逐条列出。"}</span>
          {timeline.more || wider ? <a className="text-link" href={href({ window: wider ?? timeline.window })} data-dashboard-link="">更早的记录<Icon name="arrow" /></a> : null}
        </div>
      </section>
      {selection ? <aside className="sheet span-4 timeline-selection" aria-labelledby="timeline-entry">
        <div className="sheet-head"><h2 id="timeline-entry">{selection.title}</h2><a className="text-link" href={href({ entry: null })} data-dashboard-link="">关闭</a></div>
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

import { Fragment } from "react";
import type { MemberQuery } from "../../member-location";
import { MEMBER_TIMELINE_KINDS, MEMBER_TIMELINE_WINDOWS, TIMELINE_WINDOW_LABEL as WINDOW_LABEL, WIDER_TIMELINE_WINDOW, type MemberTimelineKind, type MemberTimelineWindow } from "../../timeline-location";
import type { MemberDenialDetail, MemberTimelineModel } from "../../member-data";
import { denialWords } from "../../denial-reasons";
import { useMemberScope } from "../../member-scope";
import { formatNumber, formatRecentInstant } from "../../format";
import { Button } from "../components/button";
import { Icon } from "../icon";
import { SECTION } from "../../sections";
import { TaskClose } from "../task-workspace";
import { entryAnchor, TimelineEntryMissing, TimelineKindChip, TimelineList, timelineCut } from "../timeline-list";
import { MemberPageHead } from "../member-head";
import { KeyFilter } from "../member-key-filter";

function DenialAside({ denial, closeHref, now }: { readonly denial: MemberDenialDetail; readonly closeHref: string; readonly now: Date }) {
  const scope = useMemberScope();
  const { help, next } = denialWords(denial.code);
  const credit = denial.code === "surface_credit_exhausted";
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const action = next?.action;
  // A service account has no personal subscription to repair.
  const applicable = next && !(scope.service && action?.view === "credentials");
  return <aside className="sheet span-4 timeline-selection" id={SECTION.timelineDetail} tabIndex={-1} aria-labelledby="member-denial" data-denial-reason={denial.code}>
    <div className="sheet-head"><h2 id="member-denial">为什么被拒</h2><TaskClose href={closeHref}/></div>
    <div className="sheet-pad">
      <p><strong>{denial.services}：{denial.reason}。</strong></p>
      <p className="caption">{help ?? "请求在到达上游前被 Relay 拒绝。需要帮助时，把时间和原因告诉管理员。"}</p>
      <dl className="fact-list">
        <dt>客户端看到</dt><dd className="technical">{denial.code}</dd>
        <dt>次数</dt><dd>至少 {formatNumber(denial.count)} 次</dd>
        <dt>最早</dt><dd>{formatRecentInstant(denial.from, now)}</dd>
        <dt>最近</dt><dd>{formatRecentInstant(denial.to, now)}</dd>
        <dt>密钥</dt><dd>{denial.keys.map(key => `${key.label} ${formatNumber(key.count)} 次`).join("，")}</dd>
        {credit ? <><dt>额度重置</dt><dd>{resets} 00:00 UTC</dd></> : null}
      </dl>
    </div>
    {applicable ? <>
      <div className="sheet-head"><h3>你可以</h3></div>
      <div className="sheet-pad" data-denial-next={action?.view ?? "administrator"}>
        {action ? <Button asChild><a href={scope.href(action.view)}>{action.label}</a></Button> : null}
        <p className="caption">{next.text}</p>
      </div>
    </> : null}
  </aside>;
}

export function MemberTimelinePage({ model, query, now }: { readonly model: MemberTimelineModel; readonly query: MemberQuery; readonly now: Date }) {
  const scope = useMemberScope();
  const { timeline, denial } = model;
  const window = query.window ?? "7d";
  const href = (changes: { kind?: MemberTimelineKind | null; window?: MemberTimelineWindow; entry?: string | null }) => scope.location("timeline", {
    key: query.key, kind: changes.kind === undefined ? query.kind : changes.kind,
    window: (changes.window ?? window) === "7d" ? null : changes.window ?? window, entry: changes.entry ?? null
  });
  const selection = timeline.selection;
  const selected = denial || selection ? query.entry! : null;
  const closeHref = `${href({ entry: null })}#${entryAnchor(query.entry ?? "")}`;
  const wider = MEMBER_TIMELINE_WINDOWS.find(candidate => candidate === WIDER_TIMELINE_WINDOW[window]);
  return <>
    <MemberPageHead section="records" view="timeline" />
    <div className="page-grid">
      <div className="timeline-filters span-12">
        <KeyFilter keys={model.keys} selected={query.key ?? null} view="timeline" hidden={{ kind: query.kind ?? null, window: query.window ?? null }} />
        <nav className="chip-group" aria-label="类型">
          <a href={href({ kind: null })} aria-current={query.kind === undefined ? "true" : undefined}>全部</a>
          {MEMBER_TIMELINE_KINDS.map(kind => <TimelineKindChip key={kind} kind={kind} href={href({ kind })} current={query.kind === kind} timeline={timeline} />)}
        </nav>
        <nav className="segment" aria-label="时段">{MEMBER_TIMELINE_WINDOWS.map(candidate => <a key={candidate} href={href({ window: candidate })} aria-current={window === candidate ? "true" : undefined}>{WINDOW_LABEL[candidate]}</a>)}</nav>
      </div>
      {query.entry && !denial && !selection ? <TimelineEntryMissing widerHref={wider ? href({ kind: null, window: wider, entry: query.entry }) : null} /> : null}
      <section className={`sheet ${denial || selection ? "span-8" : "span-12"}`} aria-label="记录">
        <TimelineList days={timeline.days} selectedId={selected} entryHref={id => `${href({ entry: id })}#${SECTION.timelineDetail}`} empty={`${WINDOW_LABEL[window]}内没有记录。`} />
        <div className="sheet-foot">
          <span className="caption">{timelineCut(timeline)}{`请求与被拒保留 ${timeline.retentionDays} 天。被拒次数按时段合并，显示为“至少”。`}</span>
          {wider ? <a className="text-link" href={href({ window: wider })}>更早的记录<Icon name="arrow" /></a> : null}
        </div>
      </section>
      {denial ? <DenialAside denial={denial} closeHref={closeHref} now={now} />
        : selection ? <aside className="sheet span-4 timeline-selection" id={SECTION.timelineDetail} tabIndex={-1} aria-labelledby="member-entry">
          <div className="sheet-head"><h2 id="member-entry">{selection.title}</h2><TaskClose href={closeHref}/></div>
          <div className="sheet-pad"><dl className="fact-list">{selection.facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd className={label === "记录 ID" ? "technical" : undefined}>{value}</dd></Fragment>)}</dl></div>
        </aside> : null}
    </div>
  </>;
}

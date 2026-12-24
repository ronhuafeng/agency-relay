import type { MemberQuery } from "../../member-location";
import { MEMBER_TIMELINE_KINDS, MEMBER_TIMELINE_WINDOWS, TIMELINE_WINDOW_LABEL as WINDOW_LABEL, WIDER_TIMELINE_WINDOW, type MemberTimelineKind, type MemberTimelineWindow } from "../../timeline-location";
import { allowanceReset } from "../../attention-copy";
import type { MemberDenialDetail, MemberTimelineModel } from "../../member-data";
import { timeSpan } from "../../timeline-rows";
import { denialWords } from "../../denial-reasons";
import { useMemberScope } from "../../member-scope";
import { formatNumber, spaceMixed } from "../../format";
import { DashLink } from "../chrome";
import { Button } from "../components/button";
import { SECTION } from "../../sections";
import { entryAnchor, EntryFacts, EntryPanel, kindFilters, TimelineEntryMissing, TimelineList, timelineCut } from "../timeline-list";
import { Filters, Segment } from "../page-parts";
import { MemberPageHead } from "../member-head";
import { KeyFilter } from "../member-key-filter";

/** Why the group was refused and what to do about it, then its facts. */
function DenialPanel({ denial, closeHref, now }: { readonly denial: MemberDenialDetail; readonly closeHref: string; readonly now: Date }) {
  const scope = useMemberScope();
  const { help, next } = denialWords(denial.code);
  const named = (text: string) => spaceMixed(text.replaceAll("这个服务", denial.services));
  const today = now.toISOString(), reset = allowanceReset(new Date(denial.to));
  const spent = denial.code === "surface_credit_exhausted", over = spent && today.slice(0, 10) >= reset;
  // An old refusal asks for nothing that has happened since: its month ended, or its key was replaced or revoked.
  const settled = over || denial.keysSettled && next?.action?.view === "keys";
  // A service account has no personal subscription to repair.
  const step = !settled && next && !(scope.service && next.action?.view === "credentials") ? next : null;
  const cause = spent ? over ? `${denial.day.slice(0, 7)} 的 ${denial.services} 额度已用完，已在 ${reset} 00:00 UTC 重置。` : `本月的 ${denial.services} 额度已用完，${reset} 00:00 UTC 重置。${help}`
    : settled ? `${denial.reason}。这些请求使用的密钥后来已更换或撤销。`
    : named(help ?? "请求在到达上游前被 Relay 拒绝。需要帮助时，把时间和原因告诉管理员。");
  const day = denial.day === today.slice(0, 10) ? "今天" : denial.day.slice(0, 4) === today.slice(0, 4) ? denial.day.slice(5) : denial.day;
  return <EntryPanel titleId="member-denial" title={spaceMixed(`${denial.services} 请求被拒，${denial.reason}`)} closeHref={closeHref} reason={denial.code}>
    <p>{cause}</p>
    {step?.action ? <div data-denial-next={step.action.view}><Button asChild><a href={scope.href(step.action.view)}>{step.action.label}</a></Button></div>
      : step ? <p className="quiet" data-denial-next="administrator">{named(step.text)}</p> : null}
    <dl className="pairs">
      <dt>次数</dt><dd>至少 {formatNumber(denial.count)} 次<p className="sub">计数可能有遗漏，实际可能更多</p></dd>
      <dt>密钥</dt><dd>{denial.keys.length === 1 ? denial.keys[0]!.label : denial.keys.map(key => `${key.label} ${formatNumber(key.count)} 次`).join("，")}</dd>
      <dt>时间</dt><dd>{day} {timeSpan(denial.from, denial.to)} UTC</dd>
      <dt>客户端看到</dt><dd><span className="mono">{denial.code}</span></dd>
    </dl>
  </EntryPanel>;
}

export function MemberTimelinePage({ model, query, now }: { readonly model: MemberTimelineModel; readonly query: MemberQuery; readonly now: Date }) {
  const scope = useMemberScope();
  const { timeline, denial, keys } = model;
  const { selection } = timeline;
  const window = query.window ?? "7d";
  const href = (changes: { kind?: MemberTimelineKind | null; window?: MemberTimelineWindow; entry?: string }) => scope.location("timeline", {
    key: query.key, kind: changes.kind === undefined ? query.kind : changes.kind,
    window: (changes.window ?? window) === "7d" ? null : changes.window ?? window, entry: changes.entry ?? null
  });
  const wider = MEMBER_TIMELINE_WINDOWS.find(candidate => candidate === WIDER_TIMELINE_WINDOW[window]);
  const closeHref = `${href({})}#${entryAnchor(query.entry ?? "")}`;
  const sheet = <section className="sheet own-records" aria-label="记录">
    <TimelineList days={timeline.days} selectedId={denial || selection ? query.entry! : null} entryHref={id => `${href({ entry: id })}#${SECTION.timelineDetail}`} empty={`${WINDOW_LABEL[window]}内没有记录。`} />
    <div className="sheet-foot"><p data-retention="">{timelineCut(timeline)}请求与被拒保留 {timeline.retentionDays} 天。</p>{wider ? <DashLink className="link" href={href({ window: wider })}>更早的记录</DashLink> : null}</div>
  </section>;
  return <>
    <MemberPageHead section="records" view="timeline" />
    <div className="toolbar">
      <Filters label="类型" options={kindFilters(MEMBER_TIMELINE_KINDS, query.kind ?? null, kind => href({ kind }), timeline)} />
      <div className="end timeline-scope">
        {keys.length > 1 || query.key ? <KeyFilter keys={keys} selected={query.key ?? null} hidden={{ kind: query.kind ?? null, window: query.window ?? null }} /> : null}
        <Segment label="时段" options={MEMBER_TIMELINE_WINDOWS.map(candidate => ({ label: WINDOW_LABEL[candidate], href: href({ window: candidate }), current: window === candidate }))} />
      </div>
    </div>
    {query.entry && !denial && !selection ? <TimelineEntryMissing widerHref={wider ? href({ kind: null, window: wider, entry: query.entry }) : null} /> : null}
    {denial || selection ? <div className="with-entry">
      {sheet}
      {denial ? <DenialPanel denial={denial} closeHref={closeHref} now={now} />
        : <EntryPanel titleId="member-entry" title={selection!.title} closeHref={closeHref}><EntryFacts facts={selection!.facts} /></EntryPanel>}
    </div> : sheet}
  </>;
}

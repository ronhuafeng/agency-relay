import type { Attention } from "../../attention";
import { attentionCopy, attentionOrder } from "../../attention-copy";
import type { InboxModel } from "../../inbox-data";
import type { DashboardRange } from "../../admin-location";
import { formatNumber } from "../../format";
import { AttentionList } from "../attention-list";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { TimelineList } from "../timeline-list";
import { SECTION } from "../../sections";

const RANGES = [["1d", "1 天"], ["7d", "7 天"], ["30d", "30 天"]] as const;

/** What the inbox checked, in one line under the list: every kind of object and how many of it. */
function CheckedScope({ checked }: { readonly checked: Attention["checked"] }) {
  const counts: Array<[string, number]> = [
    ["上游连接", checked.credentials], ["新密钥的默认连接", checked.services], ["上游来源", checked.upstreams], ["工具服务", checked.tools],
    ["启用的账号", checked.users], ["服务账号", checked.serviceAccounts], ["有效密钥", checked.keys]
  ];
  return <div className="sheet-foot"><p className="caption" data-checked-scope="">已检查 {counts.map(([label, count]) => `${label} ${formatNumber(count)}`).join(" · ")}</p></div>;
}

/** One section whose read failed; the others still show what is known. Its link has no fragment: from this same address that would only scroll, not read again. */
function Unreadable({ what, range }: { readonly what: string; readonly range: DashboardRange }) {
  return <p className="sheet-pad" role="alert" data-read-state="unavailable">{what}暂时无法读取。<a className="text-link" href={adminHref("inbox", { range: range.trend.key })}>重新读取</a></p>;
}

export function InboxPage({ inbox, range, now }: { readonly inbox: InboxModel; readonly range: DashboardRange; readonly now: Date }) {
  const { from, to } = range.trend;
  const requests = inbox.requests;
  const items = (inbox.attention?.items ?? []).map(item => ({ ...item, copy: attentionCopy(item, now) })).sort(attentionOrder)
    .map(({ id, copy }) => ({ id, copy, action: copy.action && { ...copy.action, primary: copy.tone === "bad" } }));
  return <>
    <div className="page-stack inbox-page">
        <section className="sheet" aria-label="待处理">{inbox.attention ? <>{items.length ? <AttentionList items={items} /> : <p className="attention-none">现在没有需要处理的事。</p>}<CheckedScope checked={inbox.attention.checked} /></>
          : <Unreadable what="需要处理的事" range={range} />}</section>
        <section className="sheet" id={SECTION.inboxRequests} tabIndex={-1} aria-labelledby="inbox-requests-title">
          <div className="sheet-head">
            <h2 id="inbox-requests-title">请求</h2>
            <nav className="segmented" aria-label="时段">{RANGES.map(([key, label]) => <a key={key} href={adminHref("inbox", { range: key }, SECTION.inboxRequests)} data-dashboard-link="" aria-current={range.trend.key === key ? "true" : undefined}>{label}</a>)}</nav>
          </div>
          {requests ? <div className="metric-row">
            <div><span className="caption">已放行的请求</span><strong>{formatNumber(requests.admitted)}</strong>
              <a className="text-link" href={adminHref("requests", { audit_from: from, audit_to: to })} data-dashboard-link="">请求记录<Icon name="arrow" /></a></div>
            <div><span className="caption">明确失败</span><strong>{formatNumber(requests.failed)}</strong>
              <a className="text-link" href={adminHref("requests", { audit_from: from, audit_to: to, audit_result: "error" })} data-dashboard-link="">{requests.failed ? `这 ${formatNumber(requests.failed)} 次失败` : "失败记录"}<Icon name="arrow" /></a></div>
            <div><span className="caption">被拒（未放行）</span><strong>{requests.denied ? `至少 ${formatNumber(requests.denied)}` : "0"}</strong>
              <a className="text-link" href={adminHref("timeline", { kind_filter: "denials", window: range.trend.key })} data-dashboard-link="">按原因查看<Icon name="arrow" /></a></div>
          </div> : <Unreadable what="请求统计" range={range} />}
        </section>
        <section className="sheet" aria-labelledby="inbox-changes">
          <div className="sheet-head">
            <h2 id="inbox-changes">最近的变更</h2>
            <a className="text-link" href={adminHref("timeline", { kind_filter: "change" })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a>
          </div>
          {inbox.changes ? <TimelineList days={inbox.changes} flat empty="还没有记录到变更。" />
            : <Unreadable what="最近的变更" range={range} />}
        </section>
    </div>
  </>;
}

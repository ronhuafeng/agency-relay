import type { Attention } from "../../attention";
import { attentionCopy, attentionOrder } from "../../attention-copy";
import type { InboxModel } from "../../inbox-data";
import type { DashboardRange } from "../../admin-location";
import { formatNumber } from "../../format";
import { AttentionList } from "../attention-list";
import { DashLink } from "../chrome";
import { adminHref } from "../href";
import { PageHead, Segment } from "../page-parts";
import { TimelineList } from "../timeline-list";
import { SECTION } from "../../sections";

const RANGES = [["1d", "1 天"], ["7d", "7 天"], ["30d", "30 天"]] as const;

/** What the inbox checked, in one sentence: every kind that has objects and how many. */
function checkedScope(checked: Attention["checked"]): string {
  const services = checked.serviceAccounts ? `（含 ${formatNumber(checked.serviceAccounts)} 个服务账号）` : "";
  const kinds = ([
    [checked.credentials, "个上游连接"], [checked.services, "个默认连接"], [checked.upstreams, "个上游来源"], [checked.tools, "个工具服务"],
    [checked.users, `个启用账号${services}`], [checked.keys, "把有效密钥"]
  ] as const).filter(([count]) => count).map(([count, kind]) => `${formatNumber(count)} ${kind}`);
  return `已检查 ${kinds.slice(0, -1).join("、")}${kinds.length > 1 ? "和 " : ""}${kinds.at(-1)}。`;
}

/** One section whose read failed; the others still show what is known. Its link has no fragment: from this same address that would only scroll, not read again. */
function Unreadable({ what, range }: { readonly what: string; readonly range: DashboardRange }) {
  return <div className="sheet-body"><p role="alert" data-read-state="unavailable">{what}暂时无法读取。<a className="link" href={adminHref("inbox", { range: range.trend.key })}>重新读取</a></p></div>;
}

/** One total whose whole row leads to exactly the records it counts. */
function Total({ metric, label, value, unit, records, href }: { readonly metric: string; readonly label: string; readonly value: string; readonly unit: string; readonly records: string; readonly href: string }) {
  return <li><DashLink href={href} aria-label={`${label} ${value} ${unit}，打开${records}`}><span>{label}</span><span className="link" data-metric={metric}>{value}</span></DashLink></li>;
}

export function InboxPage({ inbox, range, now }: { readonly inbox: InboxModel; readonly range: DashboardRange; readonly now: Date }) {
  const { from, to } = range.trend;
  const { attention, requests } = inbox;
  const items = (attention?.items ?? []).map(item => ({ ...item, copy: attentionCopy(item, now) })).sort(attentionOrder)
    // One filled button at most: the first item's, when something is broken.
    .map(({ id, copy }, index) => ({ id, copy, action: copy.action && { ...copy.action, primary: index === 0 && copy.tone === "bad" } }));
  return <>
    <PageHead title={!attention ? "待处理" : items.length ? `${formatNumber(items.length)} 件事需要处理` : "没有需要处理的事"} />
    {!attention ? <section className="sheet" aria-label="待处理"><Unreadable what="需要处理的事" range={range} /></section>
      : items.length ? <section className="sheet" aria-label="待处理">
        <AttentionList items={items} />
        <p className="sheet-foot" data-checked-scope="">{checkedScope(attention.checked)}</p>
      </section>
      : <p className="note" data-checked-scope="">{checkedScope(attention.checked)}</p>}
    <div className="pair inbox-activity">
      <section className="sheet" id={SECTION.inboxRequests} tabIndex={-1} aria-labelledby="inbox-requests-title">
        <div className="sheet-head">
          <h2 id="inbox-requests-title">请求</h2>
          <Segment label="时段" options={RANGES.map(([key, label]) => ({ label, href: adminHref("inbox", { range: key }, SECTION.inboxRequests), current: range.trend.key === key }))} />
        </div>
        {requests ? <ul className="rows">
          <Total metric="admitted" label="已放行" value={formatNumber(requests.admitted)} unit="次" records="请求记录" href={adminHref("requests", { audit_from: from, audit_to: to })} />
          <Total metric="failed" label="其中失败" value={formatNumber(requests.failed)} unit="次" records="失败的请求记录" href={adminHref("requests", { audit_from: from, audit_to: to, audit_result: "error" })} />
          <Total metric="denied" label="被拒，未放行" value={requests.denied ? `至少 ${formatNumber(requests.denied)}` : "0"} unit="次" records="时间线上的被拒记录" href={adminHref("timeline", { kind_filter: "denials", window: range.trend.key })} />
        </ul> : <Unreadable what="请求统计" range={range} />}
      </section>
      <section className="sheet" aria-labelledby="inbox-changes">
        <div className="sheet-head">
          <h2 id="inbox-changes">最近的变更</h2>
          <DashLink className="link" href={adminHref("timeline", { kind_filter: "change" })}>完整时间线</DashLink>
        </div>
        {inbox.changes ? <TimelineList days={inbox.changes} flat empty="还没有记录到变更。" />
          : <Unreadable what="最近的变更" range={range} />}
      </section>
    </div>
  </>;
}

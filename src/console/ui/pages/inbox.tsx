import { Fragment } from "react";
import type { Attention } from "../../attention";
import { attentionCopy, attentionOrder } from "../../attention-copy";
import type { InboxModel } from "../../inbox-data";
import type { DashboardRange } from "../../admin-location";
import { formatNumber } from "../../format";
import { Button } from "../components/button";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { TimelineList } from "../timeline-list";
import { SECTION } from "../../sections";

const RANGES = [["1d", "1 天"], ["7d", "7 天"], ["30d", "30 天"]] as const;

function AttentionList({ attention, now }: { readonly attention: Attention; readonly now: Date }) {
  const items = attention.items.map(item => ({ ...item, copy: attentionCopy(item, now) })).sort(attentionOrder);
  if (!items.length) return <p className="attention-none">现在没有需要处理的事。</p>;
  return <ul className="attention-list">{items.map(item => <li key={item.id} data-attention={item.id}>
    <div className="attention-body">
      <p className="eyebrow" data-tone={item.copy.tone}><Icon name={item.copy.tone === "bad" ? "close" : "attention"} /><span className="sr-only">{item.copy.tone === "bad" ? "需要处理：" : "需要留意："}</span>{item.copy.object}</p>
      <h3>{item.copy.title}</h3>
      {item.copy.detail ? <p>{item.copy.detail}</p> : null}
      {item.copy.impact ? <p className="caption">{item.copy.impact}</p> : null}
    </div>
    {item.copy.action ? <Button asChild variant={item.copy.tone === "bad" ? "default" : "outline"}><a href={item.copy.action.href} data-dashboard-link="">{item.copy.action.label}</a></Button> : <span />}
  </li>)}</ul>;
}

/** What the inbox checked, in one line under the list: every kind of object and how many of it. */
function CheckedScope({ checked }: { readonly checked: Attention["checked"] }) {
  const rows: Array<[string, number, string]> = [
    ["上游连接", checked.credentials, adminHref("credentials")],
    ["新密钥的默认连接", checked.services, `${adminHref("credentials")}#${SECTION.issuanceDefaults}`],
    ["上游来源", checked.upstreams, adminHref("catalog", { by: "source" })],
    ["工具服务", checked.tools, adminHref("runtime")],
    ["启用的账号", checked.users, adminHref("people")],
    ["服务账号", checked.serviceAccounts, adminHref("people", { kind: "service" })],
    ["有效密钥", checked.keys, adminHref("people")]
  ];
  return <div className="sheet-foot"><p className="caption" data-checked-scope="">已检查 {rows.map(([label, count, href], index) =>
    <Fragment key={label}>{index ? " · " : null}<a href={href} data-dashboard-link="">{label} {formatNumber(count)}</a></Fragment>)}</p></div>;
}

/** One section whose read failed; the others still show what is known. */
function Unreadable({ what, range }: { readonly what: string; readonly range: DashboardRange }) {
  return <p className="sheet-pad" role="alert" data-read-state="unavailable">{what}暂时无法读取。<a className="text-link" href={adminHref("inbox", { range: range.trend.key })}>重新读取</a></p>;
}

export function InboxPage({ inbox, range, now }: { readonly inbox: InboxModel; readonly range: DashboardRange; readonly now: Date }) {
  const { from, to } = range.trend;
  const requests = inbox.requests;
  return <>
    <div className="page-stack inbox-page">
        <section className="sheet" aria-label="待处理">{inbox.attention ? <><AttentionList attention={inbox.attention} now={now} /><CheckedScope checked={inbox.attention.checked} /></>
          : <Unreadable what="需要处理的事" range={range} />}</section>
        <section className="sheet" aria-labelledby="inbox-requests">
          <div className="sheet-head">
            <h2 id="inbox-requests">请求</h2>
            <nav className="segmented" aria-label="时段">{RANGES.map(([key, label]) => <a key={key} href={adminHref("inbox", { range: key })} data-dashboard-link="" aria-current={range.trend.key === key ? "true" : undefined}>{label}</a>)}</nav>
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

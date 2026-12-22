import type { Attention } from "../../attention";
import { attentionCopy, attentionOrder } from "../../attention-copy";
import type { InboxModel } from "../../inbox-data";
import type { DashboardRange } from "../../admin-location";
import { formatNumber } from "../../format";
import { Button } from "../components/button";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { StateWord } from "../state-word";
import { TimelineList } from "../timeline-list";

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

/** The checked scope: every kind of object the inbox looked at, and whether any of it needs action. */
function CheckedScope({ attention }: { readonly attention: Attention }) {
  const { items, checked } = attention;
  const count = (predicate: (item: Attention["items"][number]) => boolean) => items.filter(predicate).length;
  const ids = (type: "users" | "api_keys", condition?: string) => new Set(items.flatMap(item =>
    item.object.type === type && (!condition || item.condition === condition) ? item.object.ids : [])).size;
  const credentials = new Set(items.flatMap(item => item.object.type === "credential" ? [item.object.id] : [])).size;
  const services = count(item => item.object.type === "service");
  const upstreams = count(item => item.object.type === "upstream");
  const tools = count(item => item.object.type === "tool");
  const deniedUsers = ids("users", "denied_today");
  const expiring = ids("api_keys", "expiring_in_use") + ids("api_keys", "denied_today");
  const unmanaged = ids("users", "no_manager");
  const rows: Array<{ label: string; href: string; state: { tone: "ok" | "bad" | "warn"; label: string } }> = [
    { label: `上游连接 · ${formatNumber(checked.credentials)} 条`, href: adminHref("credentials"),
      state: credentials ? { tone: "bad", label: `${formatNumber(credentials)} 条需要处理` } : { tone: "ok", label: "都在服务" } },
    { label: `新密钥的默认连接 · ${formatNumber(checked.services)} 个服务`, href: adminHref("credentials"),
      state: services ? { tone: "bad", label: `${formatNumber(services)} 个没有可用连接` } : { tone: "ok", label: "都已设置" } },
    { label: `上游来源 · ${formatNumber(checked.upstreams)} 个`, href: adminHref("catalog", { by: "source" }),
      state: upstreams ? { tone: "warn", label: `${formatNumber(upstreams)} 个需要处理` } : { tone: "ok", label: "出口正常" } },
    { label: `工具服务 · ${formatNumber(checked.tools)} 个`, href: adminHref("runtime"),
      state: tools ? { tone: "warn", label: `${formatNumber(tools)} 个需要处理` } : { tone: "ok", label: "都已就绪" } },
    { label: `账号 · ${formatNumber(checked.users)} 个`, href: adminHref("people"),
      state: deniedUsers ? { tone: "warn", label: `${formatNumber(deniedUsers)} 个被拒` } : { tone: "ok", label: "今天无人被拒" } },
    { label: `密钥 · ${formatNumber(checked.keys)} 把`, href: adminHref("people"),
      state: expiring ? { tone: "warn", label: `${formatNumber(expiring)} 把需要留意` } : { tone: "ok", label: "没有即将到期的在用密钥" } },
    { label: `服务账号 · ${formatNumber(checked.serviceAccounts)} 个`, href: adminHref("people", { kind: "service" }),
      state: unmanaged ? { tone: "warn", label: `${formatNumber(unmanaged)} 个没有管理人` } : { tone: "ok", label: "都有管理人" } }
  ];
  return <ul className="value-rows">{rows.map(row => <li key={row.label}><a href={row.href} data-dashboard-link="">{row.label}</a><StateWord {...row.state} /></li>)}</ul>;
}

export function InboxPage({ inbox, range, now }: { readonly inbox: InboxModel; readonly range: DashboardRange; readonly now: Date }) {
  const count = inbox.attention.items.length;
  const { from, to } = range.trend;
  const requests = inbox.requests;
  return <>
    <p className="page-intro">{count ? `现在仍然成立、需要管理员处理的 ${formatNumber(count)} 件事。条件消失后，条目自动消失。` : "所有检查都通过。出现需要处理的事时，会列在这里。"}</p>
    <div className="page-grid">
      <div className="page-stack span-8">
        <section className="sheet" aria-label="待处理"><AttentionList attention={inbox.attention} now={now} /></section>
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
          </div> : <p className="sheet-pad" role="alert" data-read-state="unavailable">请求统计暂时无法读取。<a href={adminHref("inbox", { range: range.trend.key })}>重试</a></p>}
        </section>
        <section className="sheet" aria-labelledby="inbox-changes">
          <div className="sheet-head">
            <h2 id="inbox-changes">最近的变更</h2>
            <a className="text-link" href={adminHref("timeline", { kind_filter: "change" })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a>
          </div>
          <TimelineList days={inbox.changes} flat empty="还没有记录到变更。" />
        </section>
      </div>
      <aside className="sheet span-4" aria-labelledby="inbox-scope">
        <div className="sheet-head"><h2 id="inbox-scope">已检查的范围</h2></div>
        <CheckedScope attention={inbox.attention} />
      </aside>
    </div>
  </>;
}

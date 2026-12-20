import type { AuthManagementProjection, StatusTone } from "../../auth-management";
import { statusToneForState } from "../../auth-management";
import type { DailyRequestObservation, RequestAttemptStateRow } from "../../../usage/queries";
import { formatNumber, formatOperatorInstantOrDash, presentText } from "../../format";
import { executionPlanPresentation } from "../../../plans/execution-plans";
import { DashLink, Panel, View } from "../chrome";
import { credentialDashboardUrl, inventoryUrl, viewHref } from "../href";
import type { CapabilitySource } from "../../../auth/credential-policy";
import { Icon } from "../icon";
import { Button } from "../components/button";
import { Badge } from "../components/badge";
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from "../components/empty";
import { UsageTrends, type UsageTrendsModel } from "../usage-trends";

export interface HomeCredential {
  readonly key: string;
  readonly label: string;
  readonly capability_source: CapabilitySource;
  readonly projection: AuthManagementProjection;
}

export interface HomeModel {
  readonly canonicalUrl: string;
  readonly userCount: number;
  readonly keyCount: number;
  readonly attempts: readonly RequestAttemptStateRow[];
  readonly requestTrend: {range: UsageTrendsModel["range"]; rows: readonly DailyRequestObservation[] | null};
  readonly credentials: readonly HomeCredential[];
  readonly trends: UsageTrendsModel | null;
}

interface AttentionItem {
  readonly kind: "client-failure" | "credential";
  readonly tone: StatusTone;
  readonly title: string;
  readonly detail: string;
  readonly href: string;
  readonly action: string;
  readonly credentialKey?: string;
}

function credentialAttention(credential: HomeCredential, base: string): AttentionItem {
  return {
    kind: "credential",
    tone: statusToneForState(credential.projection.state),
    credentialKey: credential.key,
    title: `${credential.capability_source === "chatgpt" ? "ChatGPT" : "Grok"} · ${presentText(credential.label)}`,
    detail: presentText(credential.projection.statusLabel),
    href: credentialDashboardUrl(base, credential.key),
    action: "打开连接"
  };
}

function historicalFailures(model: HomeModel): AttentionItem[] {
  const failures = [...model.attempts]
    .filter(row => row.last_failure_at && row.error_count>0)
    .sort((a, b) => b.error_count - a.error_count)
    .slice(0, 5);
  return failures.map((row) => ({
    kind: "client-failure",
    tone: "bad",
    title: executionPlanPresentation(row.plan_id).usageLabel,
    detail: `${formatNumber(row.error_count)} 次失败 / ${formatNumber(row.request_count)} 条记录 · 最近 ${formatOperatorInstantOrDash(row.last_failure_at)}`,
    href: inventoryUrl(model.canonicalUrl, { view: "requests", range: null, audit_plan: row.plan_id, audit_result: "error", audit_from: model.requestTrend.range.from, audit_to: model.requestTrend.range.to }, "request-history"),
    action: `查看这 ${formatNumber(row.error_count)} 次失败`,
  }));
}

function AttentionRow({ item }: { readonly item: AttentionItem }) {
  return <li data-attention={item.kind} data-tone={item.tone} data-attention-credential={item.credentialKey}><div><strong>{item.title}</strong><span data-credential-status={item.credentialKey ? "" : undefined}>{item.detail}</span></div><DashLink className="action-link" href={item.href}>{item.action}<Icon name="arrow"/></DashLink></li>;
}

function CredentialCards({ credentials, base }: { readonly credentials: readonly HomeCredential[]; readonly base: string }) {
  return <>{credentials.map(credential => <article key={credential.key} className="route-card" data-home-credential={credential.capability_source} data-credential-key={credential.key}>
    <div className="route-card-head"><div><DashLink className="action-link" href={credentialDashboardUrl(base, credential.key)}>{presentText(credential.label)}</DashLink><span className="meta">{credential.capability_source === "chatgpt" ? "ChatGPT" : "Grok"}{credential.capability_source==="chatgpt" && <span data-credential-admission="" hidden={credential.projection.admissionState!=="paused"}> · 已暂停接收请求</span>}</span></div><Badge data-credential-status="" className={`tone-badge tone-${statusToneForState(credential.projection.state)}`}>{presentText(credential.projection.statusLabel)}</Badge></div>
    <template data-credential-attention-item=""><AttentionRow item={credentialAttention(credential, base)}/></template>
  </article>)}</>;
}

function DailyRequests({ trend: {range, rows}, base }: {trend: HomeModel["requestTrend"]; base: string}) {
  const days = range.days.map(day => rows?.find(row => row.day === day) ?? {day, observed: 0, failed: 0});
  const observed = days.reduce((total, day) => total + day.observed, 0);
  const failed = days.reduce((total, day) => total + day.failed, 0);
  const peak = Math.max(1, ...days.map(day => day.observed));
  const rate = (errors: number, count: number) => {
    if (!count) return "—";
    const rounded = Number((errors * 100 / count).toFixed(1));
    if (errors > 0 && rounded === 0) return "<0.1%";
    if (errors < count && rounded === 100) return ">99.9%";
    return `${rounded}%`;
  };
  const ranges = <nav className="ranges" aria-label="UTC 时间范围">{([1, 7, 30] as const).map(size =>
    <DashLink key={size} href={inventoryUrl(base, {view:"overview", range:`${size}d`})} aria-current={range.key === `${size}d` ? "true" : undefined}>{size} 天</DashLink>)}</nav>;
  return <Panel title="请求记录趋势" panel="daily-requests" className="daily-observations" action={ranges}>
    {rows === null ? <p role="alert">请求趋势暂时无法读取。<DashLink href={base}>重试</DashLink></p> : <>
      <p className="caption">{range.from} 至 {range.to} UTC</p>
      <div className="incident-summary">
        <DashLink href={inventoryUrl(base,{view:"requests",range:null,audit_from:range.from,audit_to:range.to},"request-history")}>
          保留记录 <strong>{formatNumber(observed)}</strong>
        </DashLink>
        <DashLink data-tone={failed?"bad":undefined} href={inventoryUrl(base,{view:"requests",range:null,audit_from:range.from,audit_to:range.to,audit_result:"error"},"request-history")}>
          明确失败 <strong>{formatNumber(failed)}</strong>
        </DashLink>
        <span title="明确失败数除以保留记录数">失败率 <strong>{rate(failed,observed)}</strong></span>
      </div>
      {days.length>1 && <span className="daily-scroll-hint">共 {days.length} 天 · 左右滑动查看其他日期</span>}
      <div className="daily-plot" role="region" aria-label="每日保留记录及明确失败" tabIndex={0}><div className="daily-series">{days.map(day => {
        const filters = {view:"requests", range:null, audit_from:day.day, audit_to:day.day};
        return <div key={day.day} className="daily-column" data-request-day={day.day}>
          <DashLink className="daily-day" href={inventoryUrl(base, filters, "request-history")} aria-label={`${day.day} 的全部 ${day.observed} 条保留记录`}>
            <span className="daily-track"><svg viewBox="0 0 36 100" preserveAspectRatio="none" aria-hidden="true">
              <rect x="0" width="36" y={100 - day.observed * 100 / peak} height={day.observed * 100 / peak}/>
              <rect className="daily-failed" x="0" width="36" y={100 - day.failed * 100 / peak} height={day.failed * 100 / peak}/>
            </svg></span><strong>{day.day.slice(5)}</strong><span>{formatNumber(day.observed)} 条</span>
          </DashLink>
          <DashLink className="daily-errors" href={inventoryUrl(base,{...filters, audit_result:"error"},"request-history")} aria-label={`${day.day} 的 ${day.failed} 次明确失败，失败率 ${rate(day.failed, day.observed)}`}>{day.observed ? `${formatNumber(day.failed)} 次失败 · ${rate(day.failed, day.observed)}` : "无记录 · —"}</DashLink>
        </div>;
      })}</div></div>

    </>}
  </Panel>;
}

export function HomePage({ model }: { readonly model: HomeModel }) {
  const failures = historicalFailures(model);
  const attention = model.credentials.filter(credential=>["bad","warn"].includes(statusToneForState(credential.projection.state)));
  const emptyUsage = model.trends && model.trends.daily.responses.length === 0 && model.trends.daily.media.length === 0;
  const connectAction = <Button asChild><DashLink href={`${viewHref("credentials")}&task=add-credential`}>添加上游连接</DashLink></Button>;
  return <View label="首页" role="home" mode="product" className="pulse-board view-stack">
    <div className="home-operations">
      {model.credentials.length>0 && <Panel className="attention-panel" panel="attention" hidden={!attention.length} title="需要处理的连接" meta={<span data-attention-count="">{`${attention.length} 项`}</span>}>
        <ul className="attention-list" data-attention-queue="true">{attention.map(credential=>
          <AttentionRow key={credential.key} item={credentialAttention(credential,model.canonicalUrl)}/>)}</ul>
      </Panel>}
      <div className="home-investigate">
        <DailyRequests trend={model.requestTrend} base={model.canonicalUrl}/>
      {failures.length > 0 && <Panel panel="historical-failures" title="近期失败记录">
        <p className="caption">所选时段失败最多的 5 项，当前状态请查上游连接。</p>
        <ul className="attention-list">{failures.map(item=><AttentionRow key={item.href} item={item}/>)}</ul>
      </Panel>}
      </div>
    <div className="home-overview-grid">
        <section className="operator-actions" aria-label="快速排查">
          <h2>排查问题</h2>
          <DashLink href={viewHref("requests")}><Icon name="requests"/><span>追踪一次请求</span><Icon name="arrow"/></DashLink>
          <DashLink href={inventoryUrl(viewHref("people"), {kind:"everyone"})}><Icon name="people"/><span>核对账号权限</span><Icon name="arrow"/></DashLink>
          <DashLink href={viewHref("control-audit")}><Icon name="control-audit"/><span>查看管理变更</span><Icon name="arrow"/></DashLink>
        </section>
      {model.credentials.length > 0 ? <Panel className="home-connections" title="上游连接" meta={<DashLink className="action-link" href={viewHref("credentials")}>管理<Icon name="arrow"/></DashLink>}><div className="home-readiness" data-home-credentials="true"><CredentialCards credentials={model.credentials} base={model.canonicalUrl}/></div></Panel> : !emptyUsage ? <div className="account-onboarding"><p>还没有上游连接。</p>{connectAction}</div> : null}
    </div>
    <div aria-label="当前资源数量" className="magnitude-row home-resource-summary" data-home-summary="true">
      <DashLink className="magnitude" href={inventoryUrl(viewHref("people"), {kind: "everyone"})}><Icon name="people"/><span>成员与服务账号</span><strong>{formatNumber(model.userCount)}</strong><Icon name="arrow"/></DashLink>
      <div className="magnitude"><Icon name="keys"/><span>密钥</span><strong>{formatNumber(model.keyCount)}</strong></div>
      <DashLink className="magnitude" href={viewHref("credentials")}><Icon name="credentials"/><span>上游连接</span><strong>{formatNumber(model.credentials.length)}</strong><Icon name="arrow"/></DashLink>
    </div>
    </div>
    {model.trends ? <UsageTrends className="home-usage-panel" model={model.trends} emptyAction={model.credentials.length === 0 ? connectAction : undefined}/> : <Panel title="用量报告">
      <Empty role="alert" data-home-usage="unavailable"><EmptyHeader><EmptyTitle>用量暂时无法读取</EmptyTitle></EmptyHeader><EmptyContent><p>当前统计未知，请重试。</p><Button asChild variant="outline"><DashLink href={model.canonicalUrl}>重试</DashLink></Button></EmptyContent></Empty>
    </Panel>}
    {model.credentials.length === 0 && emptyUsage ? <div className="home-get-started">
      <Panel title="成员与服务"><p>管理成员的服务权限和密钥。</p><DashLink className="action-link" href={viewHref("people")}>管理成员<Icon name="arrow"/></DashLink></Panel>
      <Panel title="客户端配置"><p>为 Codex CLI、Grok Build 或 xAI API 生成配置文件。</p><DashLink className="action-link" href={viewHref("setup")}>配置客户端<Icon name="arrow"/></DashLink></Panel>
    </div> : null}
  </View>;
}

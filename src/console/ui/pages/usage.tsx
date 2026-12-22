import { UsageOverview, UsageTrends, type UsageTrendsModel } from "../usage-trends";
import { PageTabs } from "../page-tabs";
import type { PageSection } from "../../admin-location";
import { formatNumber, formatOperatorInstantOrDash, formatUsdColumn, formatUsageSeconds, personLabel, presentText } from "../../format";
import { planLabels } from "../../plan-labels";
import { PRODUCT_ACCESS } from "../../client-setup";
import { surfaceSource } from "../../../auth/credential-policy";
import type { MediaUsageSummaryRow as MediaLedgerRow, UsageSummaryRow as ResponseLedgerRow } from "../../../usage/types";
import { UsageReport, type UsageGroup } from "../usage-report";
import type { UsageFact, UsageRecord } from "../models";
import { usageCost } from "../../usage-cost";
import { Button } from "../components/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../components/input-group";
import { Download, Search } from "lucide-react";
import { adminHref, inventoryUrl, usageHref } from "../href";
import { SECTION } from "../../sections";
import { Icon } from "../icon";

export interface UsagePageModel {
  readonly trends?: UsageTrendsModel;
  readonly rows: readonly UsageSummaryRow[];
  readonly mediaRows: readonly MediaUsageSummaryRow[];
  readonly rowsTruncated: boolean;
  readonly mediaRowsTruncated: boolean;
  readonly range: {readonly emptyLabel: string; readonly rawUsageUrl: string};
  readonly filterPlaceholder?: string;
  readonly limitNote?: string;
  readonly search?: string;
  readonly searchUrl?: string;
  /** The address names an account that does not exist. */
  readonly personMissing?: boolean;
  /** The organization report's tab; its details are read only on 用量明细. */
  readonly section?: PageSection<"usage">;
}
function formatRatioPercent(numerator: number, denominator: number): string {
  return denominator > 0 ? `${(numerator / denominator * 100).toFixed(1)}%` : "—";
}
/** The subscription authority a plan's usage is billed to: the credential provider that
 * serves its surface, except xAI's explicit shared-team authority. */
function service(plan: string): {authority: string; label: string} {
  const {profile, clientLabel} = planLabels(plan);
  return {authority: profile === "xai" ? "xai" : surfaceSource(PRODUCT_ACCESS[profile].grant), label: clientLabel};
}
type UsageSummaryRow = ResponseLedgerRow;
type MediaUsageSummaryRow = MediaLedgerRow;
type UsageRow = UsageSummaryRow | MediaUsageSummaryRow;

function usageOwner(row: UsageRow) {
  return presentText(personLabel(row));
}

function recentService(row: { last_seen_at: string | null; plan_id: string }) {
  return [
    {label: "最近使用", value: formatOperatorInstantOrDash(row.last_seen_at)},
    {label: "服务", value: planLabels(row.plan_id).usageLabel}
  ];
}

function responseRecord(row: UsageSummaryRow, index: number): UsageRecord {
  const source = service(row.plan_id);
  const measured = row.token_measurements > 0;
  const metrics: UsageFact[] = [{metric:"count",label: "请求", value: formatNumber(row.requests)}, {metric:"measurement",coverage:{recorded:row.token_measurements,total:row.requests},label: "已记录令牌", value: measured ? formatNumber(row.total_tokens) : "未记录"}];
  const cost = usageCost(row.plan_id, row);
  if (cost) metrics.push({metric:"cost",basis:cost.basis,explanation:cost.help,coverage:{recorded:cost.measurements,total:row.requests},label: cost.label, value: cost.measurements > 0 ? formatUsdColumn(cost.ticks) : "未提供"});
  if (row.error_requests > 0) metrics.push({metric:"failure",label: "失败请求", value: formatNumber(row.error_requests), tone: "bad"});
  const cache = measured && row.input_tokens > 0 ? formatRatioPercent(row.cached_input_tokens, row.input_tokens) : "—";
  return {
    id: `responses-${index}`, authority: source.authority, service: source.label, plan: row.plan_id,
    owner: usageOwner(row), title: presentText(row.response_model), metrics,
    note: null,
    details: [
      {label: row.plan_id === "codex.responses" ? "HTTP 成功" : "请求成功", value: formatNumber(row.ok_requests)},
      {metric:"failure",label: "失败请求", value: formatNumber(row.error_requests)},
      {label: "模型已完成", value: row.terminal_measurements ? formatNumber(row.confirmed_completions ?? 0) : "未确认"},
      {label: "结束状态未记录", value: formatNumber(row.requests - (row.terminal_measurements ?? 0))},
      {label: "输入令牌", value: measured ? formatNumber(row.input_tokens) : "未记录"}, {label: "输出令牌", value: measured ? formatNumber(row.output_tokens) : "未记录"},
      {label: "缓存读取占比", value: cache}, {label: "令牌记录覆盖", value: `${formatRatioPercent(row.token_measurements, row.requests)} · ${formatNumber(row.token_measurements)} / ${formatNumber(row.requests)} 次请求`},
      ...(cost ? [{label: "费用记录覆盖", value: `${formatNumber(cost.measurements)} / ${formatNumber(row.requests)} 次请求`}] : []),
      ...recentService(row)
    ]
  };
}
function mediaRecord(row: MediaUsageSummaryRow, index: number): UsageRecord {
  const source = service(row.plan_id);
  const titles = {image_generation: "生成图像", image_edit: "编辑图像", video_generation: "生成视频", video_edit: "编辑视频", video_extension: "延长视频"};
  const opportunities = row.capability === "image_generation" || row.capability === "image_edit" ? row.started_jobs : row.completed_jobs + row.failed_jobs + row.expired_jobs;
  const metrics: UsageFact[] = [{metric:"count",label: "已开始", value: formatNumber(row.started_jobs)}, {metric:"measurement",coverage:{recorded:row.output_measurements,total:opportunities},label: "已记录输出", value: row.output_measurements > 0 ? formatNumber(row.outputs) : "未记录"}];
  if (row.capability.startsWith("video")) metrics.push({label: "已记录时长", value: row.duration_measurements > 0 ? formatUsageSeconds(row.video_seconds) : "未记录"});
  const cost = usageCost(row.plan_id, row);
  if (cost) metrics.push({metric:"cost",basis:cost.basis,explanation:cost.help,coverage:{recorded:cost.measurements,total:opportunities},label: cost.label, value: cost.measurements > 0 ? formatUsdColumn(cost.ticks) : "未提供"});
  return {
    id: `media-${index}`, authority: source.authority, service: source.label, plan: row.plan_id,
    owner: usageOwner(row), title: titles[row.capability], metrics, note: null,
    details: [
      ...(row.capability.startsWith("video") ? [{metric:"duration" as const,label:"已记录时长",value:row.duration_measurements > 0 ? formatUsageSeconds(row.video_seconds) : "未记录",coverage:{recorded:row.duration_measurements,total:opportunities}}] : []),
      {label: "已完成", value: formatNumber(row.completed_jobs)}, {metric:"failure",label: "失败", value: formatNumber(row.failed_jobs)}, {label: "已过期", value: formatNumber(row.expired_jobs)},
      {label: "输出记录覆盖", value: `${formatNumber(row.output_measurements)} / ${formatNumber(opportunities)} 次${row.capability.startsWith("video") ? "终态" : "请求"}`}, ...(row.capability.startsWith("video") ? [{label: "时长记录覆盖", value: `${formatNumber(row.duration_measurements)} / ${formatNumber(opportunities)} 次终态`}] : []),
      {label: "费用记录覆盖", value: `${formatNumber(row.cost_measurements)} / ${formatNumber(opportunities)} 次${row.capability.startsWith("video") ? "终态" : "请求"}`},
      ...recentService(row)
    ]
  };
}
const groupOptions = [["credential", "按上游连接"], ["user", "按使用者"], ["model", "按模型"]] as const;
type GroupBy = (typeof groupOptions)[number][0];

function groupUsage(lines: {row: UsageRow; record: UsageRecord}[], by: GroupBy): UsageGroup[] {
  const names = new Map<string, Set<string>>();
  for (const {row} of lines) {
    if (!row.credential_id || !row.credential_label) continue;
    const ids = names.get(row.credential_label) ?? new Set<string>();
    ids.add(row.credential_id);
    names.set(row.credential_label, ids);
  }

  const groups = new Map<string, UsageGroup & {
    requests: number; errors: number; tokens: number; measured: number; starts: number; mediaFailures: number; media: boolean;
  }>();
  for (const {row, record} of lines) {
    // A null connection is the member's own subscription; a shared connection always has its label.
    const id = row.credential_id ?? "";
    const name = row.credential_label ?? "";
    const upstream = !id ? "个人订阅" : (names.get(name)?.size ?? 0) > 1 ? `${name} · …${id.slice(-8)}` : name;
    const [key, label] = by === "user" ? [row.user_id, record.owner]
      : by === "model" ? [JSON.stringify([record.plan, record.title]), `${record.service} · ${record.title === "N/A" ? "模型未记录" : record.title}`]
      : [JSON.stringify([record.authority, id]), `${record.service} · ${upstream}`];
    let group = groups.get(key);
    if (!group) {
      group = {key, label, totals: "", records: [], requests: 0, errors: 0, tokens: 0, measured: 0, starts: 0, mediaFailures: 0, media: false};
      groups.set(key, group);
    }
    if ("requests" in row) {
      group.requests += row.requests;
      group.errors += row.error_requests;
      group.tokens += row.total_tokens;
      group.measured += row.token_measurements;
    } else {
      group.media = true;
      group.starts += row.started_jobs;
      group.mediaFailures += row.failed_jobs;
    }
    group.records.push({...record, upstream, note: by === "credential" ? null : upstream,
      details: [{label: "上游连接", value: upstream}, {label: "使用者 ID", value: row.user_id}, ...record.details]});
  }
  return [...groups.values()].sort((a,b) => b.requests - a.requests || b.starts - a.starts).map(group => {
    const summary: string[] = [];
    if (group.requests) {
      summary.push(`${formatNumber(group.requests)} 次请求`, group.measured ? `已记录 ${formatNumber(group.tokens)} 令牌` : "令牌未记录", `${formatNumber(group.errors)} 次失败`);
    }
    if (group.media) summary.push(`媒体开始 ${formatNumber(group.starts)}`, `媒体失败 ${formatNumber(group.mediaFailures)}`);
    return {...group, totals: summary.join(" · ")};
  });
}

export function UsagePage({model, organization = false}: {readonly model: UsagePageModel; readonly organization?: boolean}) {
  const url = new URL(model.searchUrl ?? model.trends?.navigationUrl ?? adminHref("usage"), "https://console.invalid");
  const limitNote = model.limitNote ?? "请求和媒体记录分别显示最多 250 条，导出文件中各保留最多 1,000 条。";
  const range = model.trends?.range;
  const navigation = model.trends?.navigationUrl;
  const group = groupOptions.find(([key]) => key === url.searchParams.get("group"))?.[0] ?? "credential";
  const lines = [
    ...[...model.rows].sort((a,b) => b.requests - a.requests).map((row,i) => ({row, record: responseRecord(row,i)})),
    ...model.mediaRows.map((row,i) => ({row, record: mediaRecord(row,i)}))
  ];
  const filters = [model.trends?.filterLabel, model.search ? `搜索「${model.search}」` : null].filter(Boolean).join(" · ");
  const exportScope = [model.trends?.scopeLabel, filters, range && `${range.from} 至 ${range.to} UTC`].filter(Boolean).join(" · ");
  // A range link keeps the report's tab; the member report's details link back to its details.
  const period = (details: boolean) => range && <div className="usage-period">
        <div className="usage-dates">
          <time dateTime={range.from}>{range.from}</time>
          {range.from !== range.to && <> 至 <time dateTime={range.to}>{range.to}</time></>} UTC
        </div>
        {navigation && <nav className={`${organization ? "segmented" : "ranges"} usage-period-links`} aria-label={details ? "明细时间范围" : "UTC 时间范围"}>
          {[1, 7, 30].map(size => <a key={size} href={usageHref(navigation, {range: `${size}d`}, details ? "usage-details" : "")}
            data-dashboard-link="" aria-current={range.key === `${size}d` ? "true" : undefined}>{size} 天</a>)}
        </nav>}
      </div>;
  const searchForm = <form id={SECTION.usageFilter} method="get" action={organization ? url.pathname : `${url.pathname}#usage-filter`} data-dashboard-search="" className="usage-toolbar" aria-label="筛选用量明细">
        {[...url.searchParams].filter(([key]) => key !== "q").map(([key, value]) => <input key={key} type="hidden" name={key} value={value}/>)}
        <div className="usage-search">
          <InputGroup>
            <InputGroupInput type="search" name="q" aria-label={model.filterPlaceholder ?? "搜索账号或模型"} placeholder={model.filterPlaceholder ?? "搜索账号或模型"} defaultValue={model.search ?? ""} maxLength={256} autoComplete="off"/>
            <InputGroupAddon align="inline-end">{model.search ? <a className="usage-search-clear" data-dashboard-link="" href={usageHref(`${url.pathname}${url.search}`, {q: null})}>清除</a> : null}<InputGroupButton type="submit" variant="ghost" size="icon-sm" aria-label="搜索"><Search aria-hidden="true"/></InputGroupButton></InputGroupAddon>
          </InputGroup>
        </div>
        <div className="usage-export"><Button asChild variant="ghost" size="sm"><a href={model.range.rawUsageUrl} download="usage.json" aria-label="导出数据" title="导出数据" aria-describedby="usage-export-scope"><Download className="ui-icon" aria-hidden="true"/>导出 JSON</a></Button></div>
      </form>;
  const report = lines.length > 0 ? <div id="usage-report">
        <UsageReport exportScope={exportScope} groups={organization ? groupUsage(lines, group) : undefined} control={{
          records: lines.map(line => line.record),
          emptyLabel: model.trends && model.trends.daily.responses.length === 0 && model.trends.daily.media.length === 0 ? "" : model.range.emptyLabel,
          exportUrl: model.range.rawUsageUrl,
          truncated: model.rowsTruncated || model.mediaRowsTruncated,
          filterPlaceholder: model.filterPlaceholder ?? "搜索账号或模型",
          limitNote
        }}/>
      </div> : <span className="sr-only" id="usage-export-scope">{exportScope}。{limitNote}</span>;
  if (organization) {
    const section = model.section ?? "services";
    const here = `${url.pathname}${url.search}`;
    return <div className="usage-page usage-organization">
      <div className="usage-head">
        <p className="page-intro">谁用了多少。按账号、服务和上游连接按日保留，不保存提示词和响应内容。</p>
        {period(false)}
      </div>
      <div className="page-stack usage-report-body">
        {model.personMissing && <p className="sheet sheet-pad" role="alert" data-empty="person">没有这个账号。</p>}
        {filters && <p className="usage-filter-context">{filters}</p>}
        {model.trends && <UsageOverview model={model.trends}/>}
        <PageTabs label="用量报告" current={section} tabs={[
          {id: "services", label: "按服务", href: inventoryUrl(here, {section: null})},
          {id: "details", label: "用量明细", href: inventoryUrl(here, {section: "details"})}
        ]}>
          {section === "services" ? <div className="page-grid">
            {model.trends && <UsageTrends model={model.trends} sheets/>}
            <section className="sheet span-4 usage-basis" aria-labelledby="usage-basis-title">
              <div className="sheet-head"><h2 id="usage-basis-title">口径</h2></div>
              <div className="sheet-pad">
                <p>请求按放行计，明确失败的也计；被拒的请求没有放行，不进入用量，只在请求记录的被拒汇总里按原因计数。</p>
                <p className="caption">令牌、输出和参考费用只合计上游实际报告的部分，并标出覆盖了多少次请求。参考费用不是账单。</p>
                <p className="caption">用量按账号、服务和上游连接保留，不区分密钥；按密钥只能在保留期内的请求记录里查看。</p>
                {range && !filters && <a className="text-link" data-dashboard-link="" href={adminHref("requests",{audit_from:range.from, audit_to:range.to},"request-history")}>查看同期请求<Icon name="arrow"/></a>}
              </div>
            </section>
          </div> : <section className="sheet usage-details" aria-labelledby="usage-details-title">
            <div className="sheet-head">
              <h2 id="usage-details-title">用量明细</h2>
              {lines.length > 0 && <nav className="segmented usage-group-links" aria-label="用量明细分组">
                {groupOptions.map(([key, label]) => <a key={key} data-dashboard-link="" aria-current={group === key ? "true" : undefined}
                  href={inventoryUrl(here, {group: key})}>{label}</a>)}
              </nav>}
            </div>
            <div className="usage-details-tools">{searchForm}</div>
            {report}
          </section>}
        </PageTabs>
      </div>
    </div>;
  }
  return <div className="usage-page view-stack">
    <div className="usage-query">
      {period(false)}
      {searchForm}
    </div>
    {filters && <p className="usage-filter-context">{filters}</p>}
    {model.trends && <UsageTrends model={model.trends} visibleSummary/>}
    <section id={SECTION.usageDetails} tabIndex={-1} aria-label="用量明细">
      {lines.length > 0 && <noscript>{period(true)}</noscript>}
      <header className="section-task">
        {model.rows.length+model.mediaRows.length>0 && <h2>用量明细</h2>}
      </header>
      {report}
    </section>
  </div>;
}

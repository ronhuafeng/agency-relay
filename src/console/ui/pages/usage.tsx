import type { ReactNode } from "react";
import type { DashboardRange, PageSection } from "../../admin-location";
import type { MediaUsageSummaryRow, UsageDailyResult, UsageSummaryRow } from "../../../usage/types";
import { SECTION } from "../../sections";
import { Button } from "../components/button";
import { DashLink } from "../chrome";
import { adminHref, inventoryUrl } from "../href";
import { Icon } from "../icon";
import { UsageComparisonIsland } from "../islands";
import { PageHead, Segment } from "../page-parts";
import { PageTabs } from "../page-tabs";
import { UsageScope } from "../usage-comparison";
import { groupUsage, usageRecords, type UsageGrouping } from "../usage-records";
import { ExportScope, GroupedUsage } from "../usage-report";
import { chartDays, SearchCaution, UsageDates, UsageFigures, UsageRange, usageSeries, type UsageBaseline } from "../usage-trends";

/** What a usage page reads of the ledgers: the complete daily series and the bounded detail rows. */
export interface UsageReadModel {
  readonly daily: UsageDailyResult;
  /** Coverage before a model filter; undefined without one, null when it could not be read. */
  readonly baseline?: UsageBaseline;
  readonly rows: readonly UsageSummaryRow[];
  readonly mediaRows: readonly MediaUsageSummaryRow[];
  /** Some rows are not listed. */
  readonly truncated: boolean;
  readonly search: string;
}
export interface UsagePageModel extends UsageReadModel {
  readonly canonicalUrl: string;
  readonly range: Pick<DashboardRange, "trend" | "rawUsageUrl">;
  /** The report's tab; its details are read only on 用量明细. */
  readonly section: PageSection<"usage">;
  /** The filters other than the search, as the reader knows them. */
  readonly filters: { readonly person: string | null; readonly plan: string | null; readonly model: string | null };
  /** The address names an account that does not exist. */
  readonly personMissing: boolean;
}

const GROUPINGS: readonly (readonly [UsageGrouping, string])[] = [["user", "按账号"], ["credential", "按上游连接"], ["model", "按模型"]];

export function UsagePage({ model }: { readonly model: UsagePageModel }) {
  const { canonicalUrl: here, daily, search, section, filters, range: { trend: range, rawUsageUrl } } = model;
  const url = new URL(here, "https://console.invalid");
  const unfiltered = inventoryUrl(here, { q: null, person: null, plan: null, model: null });
  const head = <PageHead title="用量报告" identity={<UsageDates range={range} search={search} />} actions={<UsageRange range={range} href={here} />} />;
  if (model.personMissing) return <>{head}<section className="sheet" aria-label="用量"><div className="sheet-body"><p role="alert" data-empty="person">没有这个账号。<DashLink className="link" href={unfiltered}>查看所有账号的用量</DashLink></p></div></section></>;

  const by = GROUPINGS.find(([key]) => key === url.searchParams.get("group"))?.[0] ?? "user";
  const sentences = [
    filters.person ? `只看 ${filters.person} 的用量。` : null,
    filters.plan ? `只看执行计划 ${filters.plan} 的用量。` : null,
    filters.model ? `模型响应请求只看 ${filters.model}，图像和视频任务不按模型筛选。` : null,
    search ? `只看账号或模型含「${search}」的用量。` : null
  ].filter(sentence => sentence !== null);
  const filtered = sentences.length > 0, empty = !daily.responses.length && !daily.media.length;
  const requestsHref = filtered ? null : adminHref("requests", { audit_from: range.from, audit_to: range.to }, "request-history");
  const nothing = (foot?: ReactNode) => <section className="sheet" id={SECTION.usageTrends} tabIndex={-1} aria-label="用量">
    <div className="sheet-body"><p role="status" data-trend-empty={filtered ? "filter" : "none"}>{filtered ? "没有匹配的用量记录。" : "暂无用量记录。"}</p></div>{foot}</section>;
  const records = section === "details" ? usageRecords(model.rows, model.mediaRows) : [], groups = groupUsage(records, by);

  return <>
    {head}
    {filtered ? <div className="usage-scope">
      <p className="note" data-usage-filter="">{sentences.join("")} <DashLink className="link" href={unfiltered}>清除筛选</DashLink></p>
      <SearchCaution baseline={model.baseline} />
    </div> : null}
    {empty ? null : <UsageFigures daily={daily} />}
    <PageTabs label="用量报告" current={section} tabs={[
      { id: "services", label: "每日用量", href: inventoryUrl(here, { section: null }) },
      { id: "details", label: "用量明细", href: inventoryUrl(here, { section: "details" }) }
    ]} />
    {section === "services" ? empty ? nothing(<UsageScope requestsHref={requestsHref} />)
      : <UsageComparisonIsland control={{ id: "usage-comparison", initialMetric: "tokens", days: chartDays(range), series: usageSeries(daily, range), sheet: { id: SECTION.usageTrends, requestsHref } }} />
      : <>
        {records.length || search ? <div className="toolbar">
          {records.length ? <Segment label="明细分组" options={GROUPINGS.map(([key, label]) => ({ label, href: inventoryUrl(here, { group: key === "user" ? null : key }), current: key === by }))} /> : null}
          <form className="usage-search end" role="search" method="get" action={url.pathname} data-dashboard-search="">
            {[...url.searchParams].filter(([key]) => key !== "q").map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
            <label className="search"><Icon name="search" /><input type="search" name="q" aria-label="搜索账号或模型" placeholder="搜索账号或模型" defaultValue={search} maxLength={256} autoComplete="off" /></label>
          </form>
          {records.length ? <Button asChild variant="outline"><a href={rawUsageUrl} download="usage.json" aria-describedby="usage-export-scope">导出 JSON</a></Button> : null}
          {records.length ? <ExportScope parts={["组织用量", ...sentences.map(sentence => sentence.replace(/。$/, "")), `${range.from} 至 ${range.to} UTC`]} limit="请求和图像、视频任务各最多列出 250 条，各最多导出 1,000 条。" /> : null}
        </div> : null}
        {model.truncated ? <p className="note" data-usage-truncated="">请求和图像、视频任务各只列出前 250 条记录，小计只含列出的记录。导出的文件中各含最多 1,000 条。</p> : null}
        {records.length ? <section className="sheet" aria-label="用量明细"><GroupedUsage groups={groups} by={by} open={search !== "" || groups.length === 1} /></section> : nothing()}
      </>}
  </>;
}

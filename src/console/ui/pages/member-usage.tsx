import type { ReactNode } from "react";
import { allowanceStop, allowanceUsed } from "../../member-data";
import { serviceLabel } from "../../client-setup";
import { useMemberScope } from "../../member-scope";
import { formatNumber } from "../../format";
import { SECTION } from "../../sections";
import type { ReadFact } from "../../member-access";
import type { SurfaceCreditState } from "../../../auth/credits";
import type { UsageTrendRange } from "../../../usage/usage-query";
import { surfaceOf } from "../../../plans/execution-plans";
import { Progress } from "../components/progress";
import { DashLink } from "../chrome";
import { usageHref } from "../href";
import { UsageComparisonIsland } from "../islands";
import { MemberPageHead } from "../member-head";
import { StateWord } from "../state-word";
import { usageRecords } from "../usage-records";
import { ExportScope, OwnUsage } from "../usage-report";
import { chartDays, SearchCaution, UsageDates, UsageFigures, UsageRange, usageSeries } from "../usage-trends";
import type { UsageReadModel } from "./usage";

export interface MemberUsageModel extends UsageReadModel {
  readonly range: UsageTrendRange;
  /** This page's own address, with its range and search. */
  readonly url: string;
  readonly exportUrl: string;
}

const service = (state: SurfaceCreditState) => serviceLabel(surfaceOf(state.surface_grant));

/** What is left, or in words why nothing is. */
function Remaining({ state }: { readonly state: SurfaceCreditState }) {
  switch (allowanceStop(state)) {
    case "exhausted": return <td data-phone="lead" data-credit-detail="exhausted"><StateWord tone="warn" label="额度用完" /><p className="sub">加额度请联系管理员</p></td>;
    case "zero-allowance": return <td className="quiet" data-credit-detail="zero-allowance">额度为 0</td>;
  }
  if (state.mode === "disabled") return <td className="quiet">已停用</td>;
  if (state.mode === "unlimited") return <td data-label="还剩">不限</td>;
  return state.remaining_credits === null ? <td className="quiet">无法读取</td> : <td data-label="还剩"><span data-credit-remaining="">{formatNumber(state.remaining_credits)}</span></td>;
}

/** This month's use against its cap. Nothing used of nothing allowed says nothing the remaining column has not said. */
function used(state: SurfaceCreditState): ReactNode {
  if (state.mode === "unlimited") return formatNumber(state.consumed_credits);
  const cap = state.mode === "limited" ? state.monthly_allowance ?? 0 : 0;
  if (cap === 0) return state.consumed_credits === 0 ? null : state.mode === "disabled" ? formatNumber(state.consumed_credits) : allowanceUsed(state);
  const share = Math.min(100, state.consumed_credits / cap * 100);
  return <>{allowanceUsed(state)}<Progress value={share} aria-label={`${service(state)} 本月已用 ${Math.round(share)}%`} data-level={share >= 100 ? "warn" : undefined} /></>;
}

/** Where the allowances come from, how they are counted, and what still works without one. */
function quotaRules(states: readonly SurfaceCreditState[], delegated: boolean): string {
  const own = states.filter(state => state.source === "personal").map(service), ownName = delegated ? "单独设置的额度" : "个人额度";
  const all = states.length > 1 ? `${states.length} 个服务都` : "";
  const source = !own.length ? `${all}使用组织默认额度` : own.length === states.length ? `${all}使用${ownName}` : `${own.join("、")} 使用${ownName}，其他服务使用组织默认额度`;
  const zero = states.some(state => allowanceStop(state) === "zero-allowance"), exhausted = states.some(state => allowanceStop(state) === "exhausted");
  const free = zero && exhausted ? "额度用完或为 0 时，仍可使用不计额度的操作。" : exhausted ? "额度用完后仍可使用不计额度的操作。" : zero ? "额度为 0 时仍可使用不计额度的操作。" : "";
  const disabled = states.some(state => state.mode === "disabled") ? "已停用的服务不能使用任何操作。" : "";
  if (states.every(state => used(state) === null)) return `${source}，加额度请联系管理员。${free}${disabled}`;
  return `${source}${own.length && own.length < states.length ? "。" : "，"}所有密钥共用，更换密钥后已用的仍然计入。被拒的请求不计。${free}${disabled}`;
}

/** This month's allowance per service: the one place a member reads their quota. */
function MemberQuota({ states, url }: { readonly states: ReadFact<SurfaceCreditState[]>; readonly url: string }) {
  const scope = useMemberScope();
  const rows = states.known ? states.value : [], anyUsed = rows.some(state => used(state) !== null);
  return <section className="sheet" aria-labelledby="member-quota" data-member-quota="true">
    <div className="sheet-head"><h2 id="member-quota">本月额度</h2>{rows[0] ? <span className="quiet">{rows[0].reset_at.slice(0, 10)}（UTC）重置</span> : null}</div>
    {!states.known ? <p className="band" role="alert" data-read-state="unknown">额度暂时无法读取。<a className="link" href={url}>重新读取</a></p> : <>
      <table className="ledger usage-quota">
        <thead><tr><th scope="col">服务</th><th scope="col">还剩（credits）</th>{anyUsed ? <th scope="col">本月已用</th> : null}</tr></thead>
        <tbody>{rows.map(state => {
          const surface = surfaceOf(state.surface_grant), amount = used(state);
          return <tr key={surface} data-surface={surface} data-credit-mode={state.mode} data-credit-source={state.source}>
            <th scope="row" className="name">{serviceLabel(surface)}</th><Remaining state={state} />
            {anyUsed ? <td data-label={amount === null ? undefined : "本月已用"} data-phone="wide">{amount}</td> : null}</tr>;
        })}</tbody>
      </table>
      <p className="sheet-foot">{quotaRules(rows, Boolean(scope.service))}</p>
    </>}
  </section>;
}

/** The range's own use: its totals, its days and one table by model. */
function MemberUsage({ model }: { readonly model: MemberUsageModel }) {
  const scope = useMemberScope();
  const { daily, range, search, url } = model, anchor = SECTION.usageTrends;
  const records = usageRecords(model.rows, model.mediaRows);
  const empty = !daily.responses.length && !daily.media.length;
  const series = usageSeries(daily, range).map(item => ({ ...item, split: records.filter(({ row, service }) => (item.kind === "task" ? "capability" in row && row.capability : !("capability" in row) && service) === item.id).length > 1 }));
  const filter = search ? <>
    <p className="note" data-usage-filter="">只看名称含「{search}」的模型。 <DashLink className="link" href={usageHref(url, { q: null }, anchor)}>清除筛选</DashLink></p>
    <SearchCaution baseline={model.baseline} />
  </> : null;
  return <section className="sheet" id={anchor} tabIndex={-1} aria-labelledby="member-usage">
    <div className="sheet-head"><h2 id="member-usage">用量</h2><UsageDates range={range} search={search} /><UsageRange range={range} href={url} anchor={anchor} /></div>
    {empty ? <div className="band usage-scope">{filter}<p role="status" data-trend-empty={search ? "filter" : "none"}>{search ? "没有匹配的用量记录。" : range.key === "1d" ? "今天没有用量记录。" : `这 ${range.days.length} 天没有用量记录。`}</p></div> : <>
      <div className="sheet-body usage-summary">
        {filter ? <div className="usage-scope">{filter}</div> : null}
        <UsageFigures daily={daily} small />
        {range.key === "1d" ? null : <UsageComparisonIsland control={{ id: "usage-comparison", initialMetric: "requests", days: chartDays(range), series }} />}
      </div>
      {model.truncated ? <p className="band note" data-usage-truncated="">模型和任务各只列出前 100 条，导出的文件也是。</p> : null}
      <OwnUsage records={records} modelHref={name => name === search || name.length > 256 ? null : usageHref(url, { q: name }, anchor)}
        exportLink={<><ExportScope parts={[scope.service ? `${scope.service.display_name} · ${scope.service.id}` : "我的用量", search && `只看名称含「${search}」的模型`, `${range.from} 至 ${range.to} UTC`]} limit="模型和任务各最多列出和导出 100 条。" />
          <a className="link nowrap usage-export" href={model.exportUrl} download="usage.json" aria-describedby="usage-export-scope">导出 JSON</a></>} />
    </>}
  </section>;
}

export function MemberUsagePage({ model, credits }: { readonly model: MemberUsageModel; readonly credits: ReadFact<SurfaceCreditState[]> }) {
  return <>
    <MemberPageHead section="records" view="usage" />
    <MemberQuota states={credits} url={model.url} />
    <MemberUsage model={model} />
  </>;
}

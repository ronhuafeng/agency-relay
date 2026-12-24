import type { ReactNode } from "react";
import { formatNumber, formatOperatorInstantOrDash, formatUsageSeconds, formatUsdColumn, spaceMixed } from "../format";
import { serviceLabel } from "../client-setup";
import type { CostBasis } from "../usage-cost";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../../usage/types";
import { Button } from "./components/button";
import { DashLink } from "./chrome";
import { Icon } from "./icon";
import { AccountName } from "./page-parts";
import { costServices, isMediaRow, type UsageGroup, type UsageGrouping, type UsageMeasures, type UsageRecord } from "./usage-records";

/** Stable hooks for a measured fact, independent of its formatted copy. */
export function coverageData(recorded: number, total: number) {
  return { "data-recorded": recorded, "data-opportunities": total };
}

/** Outcomes other than success, where there are any. A task ends on its own day: when more ended than began, they are
 * not a part of those that began, and the completed ones are named too. */
export function taskOutcomes(tasks: number, completed: number, failed: number, expired: number): string {
  const within = completed + failed + expired <= tasks;
  const outcomes = [!within && completed && `${formatNumber(completed)} 个完成`, failed && `${formatNumber(failed)} 个失败`, expired && `${formatNumber(expired)} 个过期`].filter(Boolean).join("，");
  return outcomes && within ? `其中 ${outcomes}` : outcomes;
}

/** What an export holds, for a reader who hears the link without the page around it. */
export function ExportScope({ parts, limit }: { readonly parts: readonly string[]; readonly limit: string }) {
  return <span id="usage-export-scope" hidden>{parts.filter(Boolean).join(" · ")}。{limit}</span>;
}

interface Columns { readonly requests: boolean; readonly tasks: boolean; readonly cost: boolean }
function columnsOf(records: readonly UsageRecord[]): Columns {
  return { requests: records.some(record => !isMediaRow(record.row)), tasks: records.some(record => isMediaRow(record.row)), cost: records.some(record => Object.keys(record.costs).length > 0) };
}

function MeasureHeads({ requests, tasks, cost }: Columns) {
  return <>
    {requests ? <><th scope="col" className="num" data-col="requests">请求</th><th scope="col" className="num" data-col="tokens">已记录令牌</th></> : null}
    {tasks ? <th scope="col" className="num" data-col="tasks">图像和视频任务</th> : null}
    {cost ? <th scope="col" className="num" data-col="cost">参考费用</th> : null}
  </>;
}

/** A figure stays whole; only the note under it wraps. */
const Figure = ({ children }: { readonly children: string }) => <span className="nowrap">{children}</span>;
const Sub = ({ children }: { readonly children: ReactNode }) => <>{" "}<span className="sub">{children}</span></>;

function CostCell({ measures }: { readonly measures: UsageMeasures }) {
  const amounts = (["api_equivalent", "provider_reported"] as const).flatMap(basis => measures.costs[basis] ? [{ basis, ...measures.costs[basis] }] : []);
  const recorded = amounts.filter(amount => amount.records > 0);
  const missing = [measures.unpricedRequests > 0 && `${formatNumber(measures.unpricedRequests)} 次`, measures.unpricedTasks > 0 && `${formatNumber(measures.unpricedTasks)} 个任务`].filter(Boolean).join("和 ");
  const text = ({ basis, ticks }: { basis: CostBasis; ticks: number }) =>
    `${amounts.length > 1 ? basis === "api_equivalent" ? "折算 " : "上游计量 " : ""}${formatUsdColumn(ticks)}`;
  const hooks = { "data-measure": "cost", "data-cost-basis": amounts.length ? amounts.map(amount => amount.basis).join(" ") : undefined };
  if (!amounts.length) return <td className="num" {...hooks}></td>;
  if (!recorded.length) return <td className="num quiet" data-label="参考费用" data-phone="wide" {...hooks}>未提供</td>;
  return <td className="num" data-label="参考费用" data-phone="wide" {...hooks}><Figure>{text(recorded[0]!)}</Figure>
    {recorded[1] ? <Sub>{text(recorded[1])}</Sub> : missing ? <Sub>{missing}没有计价数据</Sub> : null}</td>;
}

/** The figures of a row or a subtotal. An empty cell means that nothing of that kind is missing, failed or counted. */
function MeasureCells({ measures, columns }: { readonly measures: UsageMeasures; readonly columns: Columns }) {
  const { requests, failures, tokens, tokenRecords, tasks, completedTasks, failedTasks, expiredTasks } = measures;
  const outcomes = taskOutcomes(tasks, completedTasks, failedTasks, expiredTasks);
  return <>
    {columns.requests ? <>
      <td className="num" data-measure="requests" data-label={requests ? "请求" : undefined} data-phone="wide">{requests ? <><Figure>{formatNumber(requests)}</Figure>{failures ? <Sub>其中 {formatNumber(failures)} 次失败</Sub> : null}</> : null}</td>
      <td className={tokenRecords || !requests ? "num" : "num quiet"} data-measure="tokens" data-label={requests ? "令牌" : undefined} data-phone="wide" {...requests ? coverageData(tokenRecords, requests) : {}}>
        {!requests ? null : !tokenRecords ? "未记录" : <><Figure>{formatNumber(tokens)}</Figure>{tokenRecords < requests ? <Sub>{formatNumber(requests - tokenRecords)} 次没有记录</Sub> : null}</>}</td>
    </> : null}
    {columns.tasks ? <td className="num" data-measure="tasks" data-label={tasks || outcomes ? "图像和视频任务" : undefined} data-phone="wide">{tasks || outcomes ? <><Figure>{formatNumber(tasks)}</Figure>{outcomes ? <Sub>{outcomes}</Sub> : null}</> : null}</td> : null}
    {columns.cost ? <CostCell measures={measures} /> : null}
  </>;
}

/** How many of a row's opportunities recorded a value: the exact counts behind the row's own missing count. */
function coverage(recorded: number, total: number, unit: string, what = "记录"): string {
  if (total <= 1) return "";
  const each = unit.slice(0, 1);
  return recorded >= total ? `，${formatNumber(total)} ${unit}都有${what}` : `，${formatNumber(total)} ${unit}中 ${formatNumber(recorded)} ${each}有${what}`;
}
interface Fact { readonly metric: string; readonly label: string; readonly value: string; readonly recorded?: number; readonly total?: number }

function costFact(record: UsageRecord, total: number, unit: string): Fact[] {
  return Object.values(record.costs).map(({ ticks, records }) => ({
    metric: "cost", label: "参考费用", recorded: records, total,
    value: records ? `${formatUsdColumn(ticks)}${coverage(records, total, unit, "计价数据")}` : "未提供"
  }));
}

function responseFacts(record: UsageRecord, row: UsageSummaryRow): Fact[] {
  const { requests, ok_requests: ok, error_requests: failed, terminal_measurements: ended = 0, confirmed_completions: completed = 0 } = row;
  // A Codex response that was accepted can still end without completing; its ending is counted on its own.
  const accepted = row.plan_id === "codex.responses" ? " HTTP 成功" : "成功";
  const recorded = row.token_measurements;
  const cached = row.input_tokens > 0 ? `，其中 ${(row.cached_input_tokens / row.input_tokens * 100).toFixed(1)}% 读自缓存` : "";
  return [
    { metric: "requests", label: "请求", value: [`${formatNumber(requests)} 次`, `${formatNumber(ok)} 次${accepted}`, failed && `${formatNumber(failed)} 次失败`].filter(Boolean).join("，") },
    { metric: "completions", label: "结束状态", recorded: ended, total: requests,
      value: ended ? `${ended < requests ? `${formatNumber(requests)} 次中 ${formatNumber(ended)} 次有记录` : `${formatNumber(requests)} 次都有记录`}，其中 ${formatNumber(completed)} 次模型已完成`
        : `${requests > 1 ? `${formatNumber(requests)} 次都` : ""}没有记录，不能确认模型是否完成` },
    { metric: "tokens", label: "令牌", recorded, total: requests, value: recorded ? `${formatNumber(row.total_tokens)}${coverage(recorded, requests, "次")}` : "未记录" },
    // A total can be recorded without its parts.
    ...(row.input_tokens || row.output_tokens ? [{ metric: "input", label: "输入", value: `${formatNumber(row.input_tokens)}${cached}` }, { metric: "output", label: "输出", value: formatNumber(row.output_tokens) }] : []),
    ...costFact(record, requests, "次")
  ];
}

function taskFacts(record: UsageRecord, row: MediaUsageSummaryRow): Fact[] {
  const { started_jobs: started, completed_jobs: completed, failed_jobs: failed, expired_jobs: expired } = row;
  // Only a completed task has output, duration or cost to measure.
  const measured = (metric: string, label: string, records: number, value: string): Fact =>
    ({ metric, label, recorded: records, total: completed, value: records ? `${value}${coverage(records, completed, "个完成的任务")}` : "未记录" });
  return [
    { metric: "tasks", label: "任务", value: [`${formatNumber(started)} 个`, `${formatNumber(completed)} 个完成`, failed && `${formatNumber(failed)} 个失败`, expired && `${formatNumber(expired)} 个过期`].filter(Boolean).join("，") },
    ...(completed ? [
      measured("outputs", "输出", row.output_measurements, `${formatNumber(row.outputs)} 个`),
      ...(row.capability.startsWith("video") ? [measured("duration", "时长", row.duration_measurements, formatUsageSeconds(row.video_seconds))] : []),
      ...costFact(record, completed, "个完成的任务")
    ] : [])
  ];
}

/** One record in full, opened from its name and placed under its row. */
function RecordDetail({ id, record, own, children }: { readonly id: string; readonly record: UsageRecord; readonly own: boolean; readonly children?: ReactNode }) {
  const row = record.row, service = serviceLabel(record.service);
  const facts: Fact[] = [
    ...(record.operation ? [{ metric: "operation", label: "操作", value: record.operation }] : []),
    ...(isMediaRow(row) ? taskFacts(record, row) : responseFacts(record, row)),
    { metric: "last", label: "最近使用", value: formatOperatorInstantOrDash(row.last_seen_at) }
  ];
  return <aside id={id} popover="auto" role="dialog" aria-labelledby={`${id}-title`} className="usage-record-detail" data-usage-detail="">
    <header>
      <div><h2 id={`${id}-title`}>{record.title}</h2><p className="sub">{own ? service : spaceMixed(`${record.owner} 使用${record.connection}`)}</p></div>
      <Button type="button" variant="ghost" size="icon" popoverTarget={id} popoverTargetAction="hide" aria-label="关闭"><Icon name="close" /></Button>
    </header>
    <dl className="pairs">
      {facts.map(fact => <div key={fact.metric} data-metric={fact.metric} {...fact.total === undefined ? {} : coverageData(fact.recorded ?? 0, fact.total)}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
      {own ? null : <div data-metric="account"><dt>账号 ID</dt><dd className="mono">{record.ownerId}</dd></div>}
    </dl>
    {children}
  </aside>;
}

/** A record's row. `name` is what tells it apart from its neighbours; `under` completes a name that stands for a whole group. */
function RecordRow({ record, name, under, cells, columns, own = false, level, children }: {
  readonly record: UsageRecord; readonly name: string; readonly under?: string | null; readonly cells: ReactNode; readonly columns: Columns;
  readonly own?: boolean; readonly level?: 2; readonly children?: ReactNode;
}) {
  const id = `usage-detail-${record.id}`;
  const identity = [serviceLabel(record.service), record.title, ...own ? [] : [record.owner, record.connection]].join(" · ");
  return <tr data-level={level} data-usage-record="" data-subscription-authority={record.authority} data-usage-plan={record.plan}>
    <th scope="row"><button type="button" className="name" popoverTarget={id} aria-haspopup="dialog" aria-label={`查看用量详情：${identity}`}><span><AccountName>{name}</AccountName></span></button>
      {[under, record.operation].some(Boolean) ? <p className="sub">{[under, record.operation].filter(Boolean).join("，")}</p> : null}
      <RecordDetail id={id} record={record} own={own}>{children}</RecordDetail></th>
    {cells}
    <MeasureCells measures={record} columns={columns} />
  </tr>;
}

/** What the amounts are, once and by service, instead of on every row. */
function CostNote({ records }: { readonly records: readonly UsageRecord[] }) {
  const valued = costServices(records, "api_equivalent"), metered = costServices(records, "provider_reported");
  if (!valued.length && !metered.length) return null;
  return <div data-usage-cost-note=""><p>参考费用不是账单，没有计价数据的请求不计入。</p>
    <p>{valued.length ? `${valued.join(" 和 ")} 按 OpenAI Standard 费率折算令牌，不是订阅实付金额。` : ""}{metered.length ? `${metered.join(" 和 ")} 是上游计量的暂定金额，含已计量的工具费用。` : ""}</p></div>;
}

const GROUP_HEADS: Readonly<Record<UsageGrouping, readonly [name: string, other: string]>> = {
  user: ["账号和模型", "上游连接"], credential: ["上游连接和模型", "账号"], model: ["模型和账号", "上游连接"]
};
/** One value where the group has one, otherwise how many. */
const countCell = (values: readonly string[], label: string, unit: string) => {
  const distinct = new Set(values);
  return distinct.size === 1 ? <td data-label={label}><AccountName>{values[0]!}</AccountName></td> : <td className="quiet">{distinct.size} {unit}</td>;
};

/** The organization's ledger: a subtotal per group that opens into its records; a group of one record is that record. */
export function GroupedUsage({ groups, by, open }: { readonly groups: readonly UsageGroup[]; readonly by: UsageGrouping; readonly open: boolean }) {
  const records = groups.flatMap(group => group.records), columns = columnsOf(records);
  const [nameHead, otherHead] = GROUP_HEADS[by];
  const otherLabel = by === "credential" ? "账号" : "连接";
  const other = (record: UsageRecord) => by === "credential" ? record.owner : record.connection;
  const child = (record: UsageRecord) => by === "model" ? record.owner : record.title;
  const cells = (record: UsageRecord) => <><td data-label="服务">{serviceLabel(record.service)}</td><td data-label={otherLabel}><AccountName>{other(record)}</AccountName></td></>;
  return <>
    <table className="ledger usage-ledger" data-by={by} aria-label="用量明细">
      <thead><tr><th scope="col" data-col="name">{nameHead}</th><th scope="col" data-col="service">服务</th><th scope="col" data-col="other">{otherHead}</th><MeasureHeads {...columns} /></tr></thead>
      {groups.map(group => <tbody key={group.key} data-usage-group={group.key}>
        {group.records.length === 1 ? <RecordRow record={group.records[0]!} name={group.name} under={child(group.records[0]!)} cells={cells(group.records[0]!)} columns={columns} /> : <>
          <tr data-usage-subtotal=""><th scope="row"><button type="button" className="name" data-usage-toggle="" aria-expanded={open}><span><AccountName>{group.name}</AccountName></span><Icon name="expand" /></button></th>
            {countCell(group.records.map(record => serviceLabel(record.service)), "服务", "项服务")}
            {countCell(group.records.map(other), otherLabel, by === "credential" ? "个账号" : "个连接")}
            <MeasureCells measures={group.measures} columns={columns} /></tr>
          {group.records.map(record => <RecordRow key={record.id} record={record} name={child(record)} cells={cells(record)} columns={columns} level={2} />)}
        </>}
      </tbody>)}
    </table>
    {columns.cost ? <div className="sheet-foot"><CostNote records={records} /></div> : null}
  </>;
}

/** The reader's own ledger: one row per model or task, without the account and without naming a team connection. */
export function OwnUsage({ records, modelHref, exportLink }: {
  readonly records: readonly UsageRecord[];
  /** The page narrowed to one model; null where it already is. */
  readonly modelHref: (model: string) => string | null;
  readonly exportLink: ReactNode;
}) {
  const columns = columnsOf(records);
  return <>
    <table className="ledger usage-ledger" data-own="" aria-label="按模型的用量">
      <thead><tr><th scope="col" data-col="name">{[columns.requests && "模型", columns.tasks && "任务"].filter(Boolean).join("和")}</th><th scope="col" data-col="service">服务</th><MeasureHeads {...columns} /></tr></thead>
      <tbody>{records.map(record => {
        const href = record.model === null ? null : modelHref(record.model);
        return <RecordRow key={record.id} record={record} name={record.title} cells={<td>{serviceLabel(record.service)}</td>} columns={columns} own>
          {href ? <p><DashLink className="link" href={href}>只看这个模型的用量</DashLink></p> : null}
        </RecordRow>;
      })}</tbody>
    </table>
    <div className="sheet-foot"><CostNote records={records} />{exportLink}</div>
  </>;
}

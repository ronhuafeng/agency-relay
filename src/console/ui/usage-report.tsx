import { Button } from "./components/button";
import type { UsageRecord, UsageReportControl } from "./models";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/table";
import { coverageData } from "./usage-series";

function costFact(record: UsageRecord) {
  return record.metrics.find(metric => metric.metric === "cost");
}

function partialCoverage(record: UsageRecord): boolean {
  const facts = [record.metrics.find(metric => metric.metric === "measurement"), costFact(record), ...record.details];
  return facts.some(fact=>fact?.coverage && fact.coverage.recorded>0 && fact.coverage.recorded<fact.coverage.total);
}

/** In an own report every row belongs to the viewer, so rows omit the account. */
function Record({record, costColumn, own}: {readonly record: UsageRecord; readonly costColumn: boolean; readonly own: boolean}) {
  const title = record.title === "N/A" ? "模型未记录" : record.title;
  const count = record.metrics.find(metric=>metric.metric === "count");
  const measured = record.metrics.find(metric => metric.metric === "measurement");
  const failed = record.details.find(fact => fact.metric === "failure");
  const cost = costFact(record);
  const owner = own ? null : record.owner;
  const identity = [record.service, title, owner, record.upstream].filter(Boolean).join(" · ");
  const detailId = `usage-detail-${record.id}`;
  return (
    <TableRow role="row" className="usage-record" data-subscription-authority={record.authority} data-usage-plan={record.plan}>
      <TableCell role="cell" className="usage-record-identity"><Button type="button" variant="ghost" className="usage-record-inspect" popoverTarget={detailId} aria-label={`查看用量详情：${identity}`}><strong>{title}</strong></Button><span className="record-subline">{[record.service, owner].filter(Boolean).join(" · ")}</span><aside id={detailId} popover="auto" className="console-help-popover" aria-label="用量详情">
        <header>
          <div><h2>{record.service} · {title}</h2>{owner ? <span className="record-subline">{owner}</span> : null}</div>
          <Button type="button" variant="ghost" popoverTarget={detailId} popoverTargetAction="hide">关闭</Button>
        </header>{cost ? <p data-cost-basis={cost.basis} {...coverageData(cost.coverage)}><strong>{cost.label}</strong> · {cost.value}<br/>{cost.explanation}</p> : null}<dl className="usage-facts">{record.details.map((fact,index)=><div key={index} data-metric={fact.metric} {...coverageData(fact.coverage)}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl></aside>{record.note ? <span className="record-subline">{record.note}</span> : null}</TableCell>
      <TableCell role="cell" className="number usage-record-count"><span className="mobile-field-label">{count?.label === "请求" ? "次请求" : count?.label}</span><strong>{count?.value ?? "—"}</strong></TableCell>
      <TableCell role="cell" className="number usage-record-measurement" {...coverageData(measured?.coverage)}><span className="mobile-field-label">{measured?.label}</span><strong>{measured?.value ?? "未记录"}</strong>{measured?.coverage && measured.coverage.recorded>0 && measured.coverage.recorded<measured.coverage.total ? <small className="record-subline">已测 {measured.coverage.recorded}/{measured.coverage.total}</small> : null}</TableCell>
      <TableCell role="cell" className="number usage-record-failure"><span className="mobile-field-label">失败</span><span data-tone={failed && failed.value !== "0" ? "bad" : undefined}>{failed?.value ?? "—"}</span></TableCell>
      {costColumn ? <TableCell role="cell" className="number usage-record-cost" data-cost-basis={cost?.basis} {...coverageData(cost?.coverage)}><span className="mobile-field-label">参考费用</span><strong>{cost?.value ?? "—"}</strong>{cost ? <small className="record-subline">{cost.label}{cost.coverage ? ` · ${cost.coverage.recorded}/${cost.coverage.total}` : ""}</small> : null}</TableCell> : null}
    </TableRow>
  );
}
export interface UsageGroup {
  key: string;
  label: string;
  totals: string;
  records: UsageRecord[];
}

function UsageTable({records, costColumn, own}: {records: readonly UsageRecord[]; costColumn: boolean; own: boolean}) {
  return <div className="table-wrap usage-detail-table"><Table role="table" aria-label={own ? "按服务和模型的用量" : "按账号和服务的用量"}><TableHeader role="rowgroup"><TableRow role="row"><TableHead role="columnheader" scope="col">{own ? "服务 / 模型" : "账号 / 模型"}</TableHead><TableHead role="columnheader" scope="col" className="number">请求 / 开始</TableHead><TableHead role="columnheader" scope="col" className="number">令牌 / 输出</TableHead><TableHead role="columnheader" scope="col" className="number">失败</TableHead>{costColumn ? <TableHead role="columnheader" scope="col" className="number">参考费用（USD）</TableHead> : null}</TableRow></TableHeader><TableBody role="rowgroup" className="usage-records">{records.map(record => <Record key={record.id} record={record} costColumn={costColumn} own={own} />)}</TableBody></Table></div>;
}

/** Organization reports group rows by account. An ungrouped report is the viewer's own
 * (personal or delegated) scope: rows omit the account. Partial coverage is stated once per report. */
export function UsageReport({control, exportScope, groups}: {
  readonly control: UsageReportControl;
  readonly exportScope?: string;
  readonly groups?: readonly UsageGroup[];
}) {
  const costColumn = control.records.some(record => costFact(record) !== undefined);
  const partial = control.records.some(partialCoverage);
  return (
    <section aria-label="用量" className="usage-report view-stack" data-dashboard-mode="observe" data-view-role="usage">
      {(exportScope !== undefined || control.truncated) && <p id="usage-export-scope" className={control.truncated ? "caption" : "sr-only"}>
        {exportScope && <span className="sr-only">{exportScope}。</span>}{control.limitNote}
      </p>}
      {control.records.length > 0 ? <>
        {control.truncated ? <p className="usage-report-tools" data-usage-truncated="">当前列表未显示全部记录。</p> : null}
        {partial || costColumn ? <p className="caption">{partial ? <span data-usage-partial="">部分记录计量不完整，打开记录查看覆盖范围。</span> : null}{costColumn ? "参考费用不是账单。" : null}</p> : null}
        {groups ? groups.map(group => (
          <details key={group.key} open className="usage-group">
            <summary>
              <strong>{group.label}</strong>
              <span>{control.truncated ? "所列记录 · " : ""}{group.totals}</span>
            </summary>
            <UsageTable records={group.records} costColumn={costColumn} own={false}/>
          </details>
        )) : <UsageTable records={control.records} costColumn={costColumn} own/>}
      </> : control.emptyLabel ? <p className="empty">{control.emptyLabel}</p> : null}
    </section>
  );
}

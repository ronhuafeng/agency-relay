import { Button } from "./components/button";
import type { UsageRecord, UsageReportControl } from "./models";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/table";

function costFact(record: UsageRecord) {
  return record.metrics.find(metric => metric.metric === "cost");
}

function Record({record, costColumn}: {readonly record: UsageRecord; readonly costColumn: boolean}) {
  const title = record.title === "N/A" ? "模型未记录" : record.title;
  const count = record.metrics.find(metric=>metric.metric === "count");
  const measured = record.metrics.find(metric => metric.metric === "measurement");
  const failed = record.details.find(fact => fact.metric === "failure");
  const cost = costFact(record);
  const identity = [record.service, title, record.owner, record.upstream].filter(Boolean).join(" · ");
  const detailId = `usage-detail-${record.id}`;
  const partial = [measured,cost,...record.details].some(fact=>fact?.coverage && fact.coverage.recorded>0 && fact.coverage.recorded<fact.coverage.total);
  return (
    <TableRow role="row" className="usage-record" data-subscription-authority={record.authority} data-usage-plan={record.plan}>
      <TableCell role="cell" className="usage-record-identity"><Button type="button" variant="ghost" className="usage-record-inspect" popoverTarget={detailId} aria-label={`查看用量详情：${identity}`}><strong>{title}</strong></Button><span className="record-subline">{record.service} · {record.owner}</span>{partial ? <span className="record-subline" data-usage-partial="">部分计量</span> : null}<aside id={detailId} popover="auto" className="console-help-popover" aria-label="用量详情">
        <header>
          <div><h2>{record.service} · {title}</h2><span className="record-subline">{record.owner}</span></div>
          <Button type="button" variant="ghost" popoverTarget={detailId} popoverTargetAction="hide">关闭</Button>
        </header>{cost ? <p data-cost-basis={cost.basis}><strong>{cost.label}</strong> · {cost.value}<br/>{cost.explanation}</p> : null}<dl className="usage-facts">{record.details.map((fact,index)=><div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl></aside>{record.note ? <span className="record-subline">{record.note}</span> : null}</TableCell>
      <TableCell role="cell" className="number usage-record-count"><span className="mobile-field-label">{count?.label === "请求" ? "次请求" : count?.label}</span><strong>{count?.value ?? "—"}</strong></TableCell>
      <TableCell role="cell" className="number usage-record-measurement"><span className="mobile-field-label">{measured?.label}</span><strong>{measured?.value ?? "未记录"}</strong>{measured?.coverage && measured.coverage.recorded>0 && measured.coverage.recorded<measured.coverage.total ? <small className="record-subline">已测 {measured.coverage.recorded}/{measured.coverage.total}</small> : null}</TableCell>
      <TableCell role="cell" className="number usage-record-failure"><span className="mobile-field-label">失败</span><span data-tone={failed && failed.value !== "0" ? "bad" : undefined}>{failed?.value ?? "—"}</span></TableCell>
      {costColumn ? <TableCell role="cell" className="number usage-record-cost"><span className="mobile-field-label">参考费用</span><strong>{cost?.value ?? "—"}</strong>{cost ? <small className="record-subline">{cost.label}{cost.coverage ? ` · ${cost.coverage.recorded}/${cost.coverage.total}` : ""}</small> : null}</TableCell> : null}
    </TableRow>
  );
}
export interface UsageGroup {
  key: string;
  label: string;
  totals: string;
  records: UsageRecord[];
}

function UsageTable({records, costColumn}: {records: readonly UsageRecord[]; costColumn: boolean}) {
  return <div className="table-wrap usage-detail-table"><Table role="table" aria-label="按账号和服务的用量"><TableHeader role="rowgroup"><TableRow role="row"><TableHead role="columnheader" scope="col">账号 / 模型</TableHead><TableHead role="columnheader" scope="col" className="number">请求 / 开始</TableHead><TableHead role="columnheader" scope="col" className="number">令牌 / 输出</TableHead><TableHead role="columnheader" scope="col" className="number">失败</TableHead>{costColumn ? <TableHead role="columnheader" scope="col" className="number">参考费用（USD）</TableHead> : null}</TableRow></TableHeader><TableBody role="rowgroup" className="usage-records">{records.map(record => <Record key={record.id} record={record} costColumn={costColumn} />)}</TableBody></Table></div>;
}

export function UsageReport({control, exportScope, groups}: {
  readonly control: UsageReportControl;
  readonly exportScope?: string;
  readonly groups?: readonly UsageGroup[];
}) {
  const costColumn = control.records.some(record => costFact(record) !== undefined);
  return (
    <section aria-label="用量" className="usage-report view-stack" data-dashboard-mode="observe" data-view-role="usage">
      {(exportScope !== undefined || control.truncated) && <p id="usage-export-scope" className={control.truncated ? "caption" : "sr-only"}>
        {exportScope && <span className="sr-only">{exportScope}。</span>}{control.limitNote}
      </p>}
      {control.records.length > 0 ? <>
        {control.truncated ? <p className="usage-report-tools" data-usage-truncated="">当前列表未显示全部记录。</p> : null}
        {groups ? groups.map(group => (
          <details key={group.key} open className="usage-group">
            <summary>
              <strong>{group.label}</strong>
              <span>{control.truncated ? "所列记录 · " : ""}{group.totals}</span>
            </summary>
            <UsageTable records={group.records} costColumn={costColumn}/>
          </details>
        )) : <UsageTable records={control.records} costColumn={costColumn}/>}
      </> : control.emptyLabel ? <p className="empty">{control.emptyLabel}</p> : null}
    </section>
  );
}

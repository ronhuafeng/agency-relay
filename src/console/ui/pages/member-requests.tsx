import type { MemberQuery } from "../../member-location";
import { serviceLabel } from "../../client-setup";
import type { RequestRecordPage } from "../../request-records";
import { chargeText, requestResult } from "../../request-outcome";
import { useMemberScope } from "../../member-scope";
import { formatLatency, formatNumber, formatOperatorInstant, formatRecentInstant } from "../../format";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Icon } from "../icon";
import { StateWord } from "../state-word";
import { SECTION } from "../../sections";
import { PUBLIC_ID_PATTERN } from "../../public-id";
import { TaskClose } from "../task-workspace";
import { MemberPageHead } from "../member-head";
import { KeyFilter } from "../member-key-filter";

const RESULT_LABEL = { ok: "成功", error: "失败" } as const;

/** An owner's request list: the records, its key filter and the operation it is narrowed to. */
export interface MemberRequestsModel extends RequestRecordPage {
  readonly keys: readonly { id: string; label: string }[];
  readonly operation: string | null;
  readonly retentionDays: number;
}

export function MemberRequestsPage({ model, query, now }: { readonly model: MemberRequestsModel; readonly query: MemberQuery; readonly now: Date }) {
  const scope = useMemberScope();
  type Change = { readonly result?: MemberQuery["result"] | null; readonly before?: string | null; readonly record?: string | null };
  const href = (changes: Change) => scope.location("requests", {
    key: query.key, result: changes.result === undefined ? query.result : changes.result, day: query.day, request: query.request,
    before: changes.before === undefined ? query.before : changes.before, record: changes.record ?? null, op: query.op
  });
  const detail = model.detail;
  const filtered = query.key || query.result || query.day || query.request || query.op;
  return <>
    <MemberPageHead section="records" view="requests" />
    <div className="page-grid">
      <div className="timeline-filters span-12">
        <KeyFilter keys={model.keys} selected={query.key ?? null} view="requests" hidden={{ result: query.result ?? null, day: query.day ?? null, request: query.request ?? null, op: query.op ?? null }} />
        <nav className="chip-group" aria-label="结果">
          <a href={href({ result: null, before: null })} aria-current={query.result === undefined ? "true" : undefined}>全部</a>
          {(["ok", "error"] as const).map(result => <a key={result} href={href({ result, before: null })} aria-current={query.result === result ? "true" : undefined}>{RESULT_LABEL[result]}</a>)}
        </nav>
        <form className="member-request-search" method="get" action={scope.service ? scope.prefix : "/admin"} role="search" aria-label="按请求 ID 查找">
          {scope.service ? null : <input type="hidden" name="area" value="me" />}
          <input type="hidden" name="view" value="requests" />
          {query.key ? <input type="hidden" name="key" value={query.key} /> : null}
          <label htmlFor="member-request-id">请求 ID</label>
          <div className="member-key-filter-row"><Input id="member-request-id" name="request" type="search" defaultValue={query.request ?? ""} placeholder="请求 ID 或记录 ID" maxLength={128} autoComplete="off"
            pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} title="请输入请求 ID 或记录 ID，以字母或数字开头，可包含点、冒号、下划线和连字符。" /><Button type="submit" variant="outline">查找</Button></div>
        </form>
      </div>
      {query.record && !detail ? <p className="span-12 member-filter-note" role="status" data-request-detail="missing">没有找到这条请求记录，可能已过保留期。<a className="text-link" href={href({})}>查看全部请求</a></p> : null}
      {query.day || query.request || model.operation ? <p className="span-12 member-filter-note" data-request-filter={query.op}>
        {model.operation ? <>只看「{model.operation}」的请求。</> : null}{query.day ? <>只看 {query.day} UTC 的请求。</> : null}{query.request ? <>只看 ID 为 <code>{query.request}</code> 的请求。</> : null}
        <a className="text-link" href={scope.location("requests", { key: query.key, result: query.result })}>清除</a></p> : null}
      <section className={`sheet ${detail ? "span-8" : "span-12"}`} aria-labelledby="member-requests">
        <h2 className="sr-only" id="member-requests">{scope.service ? "请求" : "我的请求"}</h2>
        {model.rows.length ? <Table className="member-request-table" aria-labelledby="member-requests">
          <TableHeader><TableRow><TableHead>时间</TableHead><TableHead>操作</TableHead><TableHead>密钥</TableHead><TableHead>结果</TableHead><TableHead className="numeric">耗时</TableHead></TableRow></TableHeader>
          <TableBody>{model.rows.map(row => <TableRow key={row.id} data-request-record={row.id} aria-selected={detail?.id === row.id ? "true" : undefined}>
            <TableCell><a id={`request-${row.id}`} href={`${href({ record: row.id })}#${SECTION.requestDetail}`} data-dashboard-link="" data-task-link="" data-row-link=""><time dateTime={row.at}>{formatRecentInstant(row.at, now)}</time></a></TableCell>
            <TableCell><span className="two-line"><span>{row.operation}</span><span className="caption">{serviceLabel(row.surface)} · {row.method} {row.path}</span></span></TableCell>
            <TableCell>{row.keyName}</TableCell>
            <TableCell><StateWord {...requestResult(row)} />{row.status !== "ok" ? <span className="caption member-request-reason">{row.reason}</span> : null}</TableCell>
            <TableCell className="numeric">{formatLatency(row.latencyMs)}</TableCell>
          </TableRow>)}</TableBody>
        </Table> : <p className="sheet-pad">{filtered || query.before ? "没有符合条件的请求。" : `最近 ${model.retentionDays} 天没有放行的请求。`}</p>}
        <div className="sheet-foot">
          <span className="caption">{`保留 ${model.retentionDays} 天。被拒的请求不在这里，按原因记在时间线上。`}</span>
          {query.before ? <a className="text-link" href={href({ before: null })}>回到最新</a> : null}
          {model.older ? <a className="text-link" href={href({ before: model.older })}>更早的请求<Icon name="arrow" /></a> : null}
        </div>
      </section>
      {detail ? <aside className="sheet span-4 timeline-selection" id={SECTION.requestDetail} tabIndex={-1} aria-labelledby="member-request-detail" data-request-detail={detail.id}>
        <div className="sheet-head"><h2 id="member-request-detail">{detail.operation}</h2><TaskClose href={`${href({})}#request-${detail.id}`}/></div>
        <div className="sheet-pad"><dl className="fact-list">
          <dt>时间</dt><dd>{formatOperatorInstant(detail.at)}</dd>
          <dt>结果</dt><dd><StateWord {...requestResult(detail)} />{detail.status !== "ok" ? <span className="caption"> · {detail.reason}</span> : null}</dd>
          <dt>计额度</dt><dd data-request-charge={model.charge === "free" ? "not-counted" : model.charge && model.charge !== "unavailable" ? "counted" : "unknown"}>{chargeText(model.charge)}</dd>
          <dt>服务</dt><dd>{serviceLabel(detail.surface)} · 经{detail.via === "personal" ? "个人订阅" : "团队连接"}</dd>
          <dt>路径</dt><dd className="technical">{detail.method} {detail.path}</dd>
          <dt>密钥</dt><dd>{detail.keyName}</dd>
          {detail.upstreamStatus !== null ? <><dt>上游状态</dt><dd>HTTP {detail.upstreamStatus}</dd></> : null}
          <dt>耗时</dt><dd>{formatLatency(detail.latencyMs)}</dd>
          <dt>令牌</dt><dd>{detail.tokens === null ? "未记录" : `${formatNumber(detail.tokens)}${detail.inputTokens !== null && detail.outputTokens !== null ? `（输入 ${formatNumber(detail.inputTokens)}，输出 ${formatNumber(detail.outputTokens)}）` : ""}`}</dd>
          {detail.requestId ? <><dt>请求 ID</dt><dd className="technical">{detail.requestId}</dd></> : null}
          <dt>记录 ID</dt><dd className="technical">{detail.id}</dd>
        </dl></div>
        <div className="sheet-foot"><span className="caption">不保存请求和响应的内容。</span></div>
      </aside> : null}
    </div>
  </>;
}

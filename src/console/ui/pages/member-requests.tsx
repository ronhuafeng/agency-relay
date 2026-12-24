import type { MemberQuery } from "../../member-location";
import { useMemberScope } from "../../member-scope";
import type { OpenedRequest, RequestRecordPage } from "../../request-records";
import { Button } from "../components/button";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { MemberPageHead } from "../member-head";
import { Crumb } from "../crumb";
import { Filters, PageHead } from "../page-parts";
import { TaskLink } from "../chrome";
import { RequestIdSearch } from "../request-id-search";
import { ChargeFact, Fact, LatencyFact, OutcomeNote, recordIdentity, RequestOperation, RequestRow, TokenFact } from "../request-parts";

/** An owner's request list: the records, its key filter and the operation it is narrowed to. */
interface MemberRequestList extends RequestRecordPage {
  readonly keys: readonly { id: string; label: string }[];
  readonly operation: string | null;
  readonly retentionDays: number;
}
/** The list, or one of the owner's records on its own page. */
export type MemberRequestsModel = MemberRequestList | OpenedRequest;

type Change = { readonly result?: MemberQuery["result"] | null; readonly before?: string | null; readonly record?: string | null };
type ListHref = (changes: Change) => string;

const connectionKind = (via: "personal" | "team") => via === "personal" ? "个人订阅" : "团队连接";

export function MemberRequestsPage({ model, query }: { readonly model: MemberRequestsModel; readonly query: MemberQuery }) {
  const scope = useMemberScope();
  /** The list as it is, with some of its fields changed; it never keeps an open record. */
  const href: ListHref = changes => scope.location("requests", {
    key: query.key, result: changes.result === undefined ? query.result : changes.result, day: query.day, request: query.request,
    before: changes.before === undefined ? query.before : changes.before, record: changes.record ?? null, op: query.op
  });
  return "record" in model ? <MemberRequestRecord {...model} listHref={href({})} /> : <MemberRequestList model={model} query={query} href={href} />;
}

function MemberRequestRecord({ record, charge, listHref }: OpenedRequest & { readonly listHref: string }) {
  const scope = useMemberScope();
  return <>
    <Crumb steps={[{ label: scope.title(scope.view("requests")), href: `${listHref}#request-${record.id}`, closes: true }]} />
    <PageHead title={record.operation} identity={<time dateTime={record.at}>{recordIdentity(record)}</time>} />
    <OutcomeNote record={record} />
    <section className="sheet" aria-label="这次请求" data-request-detail={record.id}>
      <div className="sheet-body"><dl className="facts wide">
        <ChargeFact charge={charge} />
        <LatencyFact record={record} />
        <TokenFact record={record} />
        <Fact label="密钥">{record.keyName}</Fact>
        <Fact label="连接">{connectionKind(record.via)}</Fact>
        <Fact label="接口" mono>{record.method} {record.path}</Fact>
      </dl></div>
      <div className="band"><dl className="pairs request-identifiers">
        <dt>记录 ID</dt><dd className="mono">{record.id}</dd>
        {record.requestId ? <><dt>请求 ID</dt><dd className="mono">{record.requestId}</dd></> : null}
      </dl></div>
      <p className="sheet-foot"><span>需要管理员帮忙时，提供记录 ID。{record.requestId ? "客户端重试可能共用同一个请求 ID。" : null}</span>
        {record.requestId ? <TaskLink className="link" href={scope.location("requests", { request: record.requestId })}>同一请求 ID 的记录</TaskLink> : null}</p>
    </section>
  </>;
}

function MemberRequestList({ model, query, href }: { readonly model: MemberRequestList; readonly query: MemberQuery; readonly href: ListHref }) {
  const scope = useMemberScope();
  const title = scope.view("requests");
  const timeline = <TaskLink className="link" href={scope.location("timeline", { key: query.key, kind: "denials" })}>时间线</TaskLink>;
  const narrowed = Boolean(query.key || query.result || query.day || query.request || query.op);
  const none = !model.rows.length && !narrowed && !query.before;
  const kept = { result: query.result, day: query.day, op: query.op };
  return <>
    <MemberPageHead section="records" view="requests" />
    {none ? null : <div className="toolbar">
      <Filters label="结果" options={([["all", "已放行", null], ["ok", "成功", "ok"], ["error", "失败", "error"]] as const).map(([id, label, result]) =>
        ({ id, label, href: href({ result, before: null }), current: (query.result ?? null) === result }))} />
      <form className="end request-lookup" method="get" action={scope.service ? scope.prefix : "/admin"} role="search" aria-label="按密钥和 ID 查找" data-submit-on-change="">
        {scope.service ? null : <input type="hidden" name="area" value="me" />}
        <input type="hidden" name="view" value="requests" />
        {Object.entries(kept).map(([name, value]) => value ? <input key={name} type="hidden" name={name} value={value} /> : null)}
        <NativeSelect name="key" aria-label="密钥" defaultValue={query.key ?? ""}>
          <NativeSelectOption value="">全部密钥</NativeSelectOption>
          {model.keys.map(key => <NativeSelectOption key={key.id} value={key.id}>{key.label}</NativeSelectOption>)}
        </NativeSelect>
        <RequestIdSearch name="request" value={query.request ?? ""} />
        <span className="unscripted-only"><Button type="submit" variant="outline">查找</Button></span>
      </form>
    </div>}
    {query.record ? <p className="note" role="status" data-request-detail="missing">没有找到这条请求记录，可能已过保留期。</p> : null}
    {query.day || model.operation ? <p className="note" data-request-filter={query.op ?? query.day}><span>
      只看{query.day ? ` ${query.day}（UTC）` : ""}{query.day && model.operation ? "，" : ""}{model.operation ? `「${model.operation}」` : ""}的请求。
      <TaskLink className="link" href={scope.location("requests", { key: query.key, result: query.result })}>清除</TaskLink></span></p> : null}
    <section className="sheet" aria-label={title}>
      {model.rows.length ? <table className="ledger member-request-ledger" aria-label={title}>
        <thead><tr><th scope="col">时间（UTC）</th><th scope="col">操作</th><th scope="col">密钥</th><th scope="col">结果</th><th scope="col" className="num">耗时</th></tr></thead>
        <tbody>{model.rows.map(row => <RequestRow key={row.id} row={row} href={href({ record: row.id })}>
          <RequestOperation row={row} via={connectionKind(row.via)} />
          <td>{row.keyName}</td>
        </RequestRow>)}</tbody>
      </table> : <p className="sheet-body quiet" data-request-empty={none ? "none" : "filter"}>{none
        ? <span>最近 {model.retentionDays} 天没有放行的请求。被拒的请求记在{timeline}上。</span>
        : query.before && !narrowed ? "没有更早的请求。" : "没有符合条件的请求。"}</p>}
      {none ? null : <div className="sheet-foot">
        <span>{`记录保留 ${model.retentionDays} 天，不含提示词和响应内容。`}被拒的请求按原因记在{timeline}上。</span>
        {query.before || model.older ? <nav className="request-pagination" aria-label="请求记录分页">
          {query.before ? <TaskLink className="link" href={href({ before: null })}>回到最新</TaskLink> : null}
          {model.older ? <TaskLink className="link" href={href({ before: model.older })}>更早的请求</TaskLink> : null}
        </nav> : null}
      </div>}
    </section>
  </>;
}

import { capabilitySourceLabel } from "../../../auth/credential-policy";
import type { ConsolePageModel } from "../../dashboard-data";
import { personLabel } from "../../format";
import { ObjectSearchForm } from "../console-chrome";
import { adminHref } from "../href";
import { Icon } from "../icon";
import { AccountName, PageHead } from "../page-parts";
import { RequestOperation, RequestRow } from "../request-parts";

type Results = Extract<ConsolePageModel, { view: "search" }>["results"];
type Account = NonNullable<Results["people"]>["rows"][number];

function accountKind(user: Account): string {
  return (user.status === "active" ? "" : "已停用的") + (user.account_kind === "service" ? "服务账号" : user.role === "admin" ? "管理员" : "成员");
}

/** An account found by its ID shows the ID; mailboxes and service account names are unique. */
function AccountRow({ user, q }: { readonly user: Account; readonly q: string }) {
  const name = personLabel(user);
  return <tr>
    <th scope="row"><a data-row-link="" className={user.status === "active" ? "name" : "name quiet"} href={adminHref("people", { person: user.id, kind: "everyone", q }, "person-detail")}>{name}</a>
      {!name.toLowerCase().includes(q.toLowerCase()) ? <p className="sub">账号 ID <span className="mono">{user.id}</span></p> : null}</th>
    <td className="quiet" data-phone="wide">{accountKind(user)}{user.account_kind === "service" ? <>，<span className="nowrap">{user.owner_email ? `由 ${user.owner_email} 管理` : "没有管理人"}</span></> : null}</td>
  </tr>;
}

function More({ children, href, label }: { readonly children: string; readonly href: string; readonly label: string }) {
  return <p className="sheet-foot" data-search-more=""><span>{children}</span><a className="link" href={href}>{label}</a></p>;
}

/** What each part of the organization can be found by, when nothing matched. */
function NoMatch({ retentionDays }: Pick<Results, "retentionDays">) {
  return <section className="sheet" aria-label="查找范围" data-empty="search">
    <table className="ledger lookup-ledger">
      <thead><tr><th scope="col">查找范围</th><th scope="col">可以输入</th></tr></thead>
      <tbody>
        <tr><th scope="row"><a data-row-link="" className="name" href={adminHref("people")}>成员与服务</a></th><td data-phone="wide" data-label="可以输入">邮箱、服务账号名称或账号 ID 的一部分</td></tr>
        <tr><th scope="row"><a data-row-link="" className="name" href={adminHref("credentials")}>上游连接</a></th><td data-phone="wide" data-label="可以输入">连接名称的一部分</td></tr>
        <tr><th scope="row"><a data-row-link="" className="name" href={adminHref("requests")}>请求记录</a></th><td data-phone="wide" data-label="可以输入">完整的请求 ID 或记录 ID
          <p className="sub">记录保留 {retentionDays} 天。被拒的请求没有记录，按原因记在<a className="link nowrap" href={adminHref("timeline", { kind_filter: "denials" })}>时间线</a>上。</p></td></tr>
      </tbody>
    </table>
    <p className="sheet-foot">密钥不在查找范围内，请到持有它的账号里查看。</p>
  </section>;
}

export function SearchPage({ model }: { readonly model: Extract<ConsolePageModel, { view: "search" }> }) {
  const { q, people, credentials, requests, connections, retentionDays } = model.results;
  const accounts = people?.rows ?? [], links = credentials?.rows ?? [], records = requests?.rows ?? [];
  const repeated = (label: string) => links.filter(row => row.label === label).length > 1;
  const unreadable = ([["accounts", "账号", people], ["connections", "上游连接", credentials], ["requests", "请求记录", requests]] as const).filter(([, , read]) => read === null);
  const matched = accounts.length + links.length + records.length > 0;
  return <>
    <PageHead title={matched || unreadable.length ? "搜索结果" : "没有找到匹配项"} />
    <ObjectSearchForm query={q} />
    {unreadable.length ? <p className="note warn" role="alert" data-search-unreadable={unreadable.map(([kind]) => kind).join(" ")}><Icon name="attention" />
      <span>暂时无法读取{unreadable.map(([, label]) => label).join("、")}，{matched ? "结果不完整" : "其他范围没有匹配项"}。<a className="nowrap" href={model.canonicalUrl}>重新读取</a></span></p> : null}
    {!matched && !unreadable.length ? <NoMatch retentionDays={retentionDays} /> : null}
    {accounts.length + links.length ? <section className="sheet" aria-label="账号和连接">
      <table className="ledger lookup-ledger">
        <thead><tr><th scope="col">名称</th><th scope="col">类型</th></tr></thead>
        <tbody>
          {accounts.map(user => <AccountRow key={user.id} user={user} q={q} />)}
          {links.map(row => <tr key={row.key}>
            <th scope="row"><a data-row-link="" className="name" href={adminHref("credentials", { credential: row.key })}>{row.label}</a>
              {repeated(row.label) ? <p className="sub">连接 ID <span className="mono">{row.id}</span></p> : null}</th>
            <td className="quiet" data-phone="wide">{capabilitySourceLabel(row.source)} 连接</td>
          </tr>)}
        </tbody>
      </table>
      {people?.more ? <More href={adminHref("people", { kind: "everyone", q })} label="查看全部匹配的账号">还有更多匹配的账号，这里只列出前 5 个。</More> : null}
      {credentials?.more ? <More href={adminHref("credentials")} label="查看全部上游连接">还有更多匹配的上游连接，这里只列出前 5 个。</More> : null}
    </section> : null}
    {records.length ? <section className="sheet" aria-label="请求记录">
      <table className="ledger request-ledger">
        <thead><tr><th scope="col">时间（UTC）</th><th scope="col">账号与密钥</th><th scope="col">操作</th><th scope="col">结果</th><th scope="col" className="num">耗时</th></tr></thead>
        <tbody>{records.map(row => <RequestRow key={row.id} row={row} href={row.href}>
          <td className="request-account"><AccountName>{row.account}</AccountName><p className="sub">{row.keyName}</p></td>
          <RequestOperation row={row} via={row.credentialId ? connections[row.credentialId] ?? row.credentialId : "个人连接"} />
        </RequestRow>)}</tbody>
      </table>
      {requests?.more ? <More href={adminHref("requests", { audit_request: q })} label="查看全部匹配的请求记录">还有更多匹配的请求记录，这里只列出前 5 条。</More> : null}
    </section> : null}
  </>;
}

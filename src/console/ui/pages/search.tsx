import { capabilitySourceLabel } from "../../../auth/credential-policy";
import type { ConsolePageModel } from "../../dashboard-data";
import { formatRecentInstant } from "../../format";
import { requestResult } from "../../request-outcome";
import { ObjectSearchForm } from "../console-chrome";
import { adminHref } from "../href";
import { Icon } from "../icon";

export function SearchPage({model}:{model:Extract<ConsolePageModel,{view:"search"}>}) {
  const {q,people,credentials,partial,requests,requestUrl}=model.results;
  const groups = [
    {label:"账号",all:adminHref("people",{kind:"everyone",q}),
      more:people?.more,rows:people?.rows.map(row=>({href:adminHref("people",{person:row.id,kind:"everyone",q},"person-detail"),title:row.title,detail:row.id}))},
    {label:"上游连接",all:adminHref("credentials"),partial,
      more:credentials.more,rows:credentials.rows.map(row=>({href:adminHref("credentials",{credential:row.key}),title:row.title,detail:capabilitySourceLabel(row.source)+(credentials.rows.some(other=>other!==row && other.title===row.title) ? " · "+row.key.slice(-6) : "")}))},
    {label:"请求记录",all:requestUrl,
      more:requests?.more,rows:requests?.rows.map(row=>({href:row.href,title:row.title,detail:`${formatRecentInstant(row.at, new Date(model.nowMs))} · ${requestResult(row).label}`}))}
  ];
  return <section className="search-results">
    <ObjectSearchForm query={q}/>
    {groups.map(group=><section key={group.label} aria-label={group.label}>
      <header className="section-task"><h2>{group.label}</h2>{group.all && <a href={group.all}>查看全部{group.label}<Icon name="arrow"/></a>}</header>
      {!group.rows || group.partial ? <p role="alert">部分结果暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p> :
        !group.rows.length && <p className="caption" data-empty={group.all ? "none" : "needs-request-id"}>{group.all?"没有匹配项":"需要完整的请求 ID"}</p>}
      {group.rows?.map(row=><a key={row.href} href={row.href}><span>{row.title}</span><small>{row.detail}</small><Icon name="arrow"/></a>)}
      {group.more && <p className="caption" data-search-more="">还有更多匹配项，这里只列出前 {group.rows?.length} 项。</p>}
    </section>)}
  </section>;
}

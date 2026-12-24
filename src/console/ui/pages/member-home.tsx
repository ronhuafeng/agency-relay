import type { SurfaceCreditState } from "../../../auth/credits";
import type { RuntimeMemberModel } from "../../../runtime/oauth";
import { serviceLabel } from "../../client-setup";
import { KEY_CAP_RULE } from "../../key-label";
import { allowanceUsed } from "../../member-data";
import type { MemberHomeModel, MemberKeyRow, MemberServiceRow, Phrase, ServiceState } from "../../member-home";
import { memberHref } from "../../member-href";
import { useMemberScope } from "../../member-scope";
import { Button } from "../components/button";
import { Progress } from "../components/progress";
import { Icon } from "../icon";
import { Crumb } from "../crumb";
import { PageHead } from "../page-parts";
import { StateWord } from "../state-word";
import { TimelineList } from "../timeline-list";
import { RuntimeServiceRows } from "./runtime";

/** A sentence with its links in place. */
function Sentence({ text }: { readonly text: Phrase }) {
  return text.map((part, index) => typeof part === "string" ? part : "together" in part ? <span key={index} className="nowrap">{part.together}</span> : <a key={index} className="link" href={part.href}>{part.label}</a>);
}

/** One thing that holds for a service: the state, when it began and what it refused, and what follows. */
function State({ state: { item, tone, title, detail, note } }: { readonly state: ServiceState }) {
  return <div className="home-state" data-attention={item ?? undefined} data-tone={tone === "bad" || tone === "warn" ? tone : undefined}>
    {tone === "bad" || tone === "warn" ? <p><StateWord tone={tone} label={<span>{title}</span>} /></p>
      : <p className={tone === "quiet" ? "quiet" : undefined}>{title}{detail ? <>，<Sentence text={detail} /></> : null}</p>}
    {detail && (tone === "bad" || tone === "warn") ? <p><Sentence text={detail} /></p> : null}
    {note ? <p className="sub">{note}</p> : null}
  </div>;
}

/** What was used of this month's allowance. Nothing used of nothing allowed is said in words. */
function Allowance({ id, quota }: { readonly id: MemberServiceRow["id"]; readonly quota: SurfaceCreditState | null }) {
  if (!quota) return <td data-phone="wide" data-label="本月已用" className="quiet">无法读取</td>;
  const cap = quota.mode === "limited" ? quota.monthly_allowance ?? 0 : 0;
  if (quota.mode !== "unlimited" && cap === 0) return quota.consumed_credits === 0
    ? <td data-phone="wide" className="quiet">{quota.mode === "disabled" ? "已停用" : "额度为 0"}</td>
    : <td data-phone="wide" data-label="本月已用" className="quiet">{allowanceUsed(quota)}</td>;
  const share = cap ? Math.min(100, quota.consumed_credits / cap * 100) : null;
  return <td data-phone="wide" data-label="本月已用">{allowanceUsed(quota)}
    {share === null ? null : <Progress value={share} aria-label={`${serviceLabel(id)} 本月已用 ${Math.round(share)}%`} data-level={share >= 100 ? "warn" : undefined} />}</td>;
}

function Services({ model }: { readonly model: MemberHomeModel }) {
  const { service } = useMemberScope();
  // Without an exception every service works, and without a key there is no result to expect.
  const states = model.services.some(row => row.states.length), latest = model.services.some(row => row.latest);
  return <section className="sheet" aria-label={service ? "服务" : "我的服务"}>
    <table className="ledger home-services" data-columns={states ? latest ? "all" : "states" : latest ? "results" : undefined}>
      <thead><tr><th scope="col">服务</th>{states ? <th scope="col">现在</th> : null}<th scope="col">本月已用</th>{latest ? <th scope="col">最近结果（UTC）</th> : null}</tr></thead>
      <tbody>{model.services.map(row => <tr key={row.id} data-surface={row.id} data-service-reason={row.reason} data-latest-result={row.latest?.state} data-detailed={row.states.some(state => state.note || state.tone === "bad" || state.tone === "warn") || row.states.length > 1 ? "" : undefined}>
        <th scope="row" className="name">{row.href ? <a className="name" href={row.href}>{serviceLabel(row.id)}</a> : serviceLabel(row.id)}</th>
        {states ? <td data-phone="wide">{row.reason === "metadata-ready" ? <p>可用</p> : null}{row.states.map((state, index) => <State key={index} state={state} />)}</td> : null}
        <Allowance id={row.id} quota={row.quota} />
        {latest ? row.latest ? <td data-phone="wide" data-label="最近结果（UTC）" className={row.latest.state === "none" || row.latest.state === "unknown" ? "quiet" : undefined}>{row.latest.text}</td> : <td /> : null}
      </tr>)}</tbody>
    </table>
    {model.allowanceRule ? <p className="sheet-foot">{model.allowanceRule}</p> : null}
  </section>;
}

function KeyRow({ row }: { readonly row: MemberKeyRow }) {
  const { href } = useMemberScope(), expiring = row.state.tone === "warn";
  return <li data-key-state={row.state.hook} data-attention={row.item ?? undefined}>
    <div className="grow">
      <p><a className={row.state.hook === "paused" ? "name quiet" : "name"} href={href("keys", row.id)} data-row-link="narrow">{row.name}</a></p>
      {expiring ? <p><StateWord tone="warn" label={`${row.state.label}${row.item ? "，近 7 天仍在使用" : ""}`} /></p> : null}
      <p className="sub">{row.services}，<span className="nowrap">{row.expires}</span> {expiring ? "到期后请求会被拒" : "到期"}</p>
    </div>
    {row.step ? <a className="link nowrap end" href={row.step.href} aria-label={`${row.step.label}：${row.name}`}>{row.step.label}</a> : null}
  </li>;
}

function Keys({ model }: { readonly model: MemberHomeModel }) {
  const scope = useMemberScope(), title = scope.service ? "密钥" : "我的密钥";
  if (!model.keys.known) return <p className="note" role="alert" data-read-state="unknown">{title}暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>;
  if (!model.keys.value.length) return null;
  return <section className="sheet" aria-labelledby="member-keys">
    <div className="sheet-head"><h2 id="member-keys">{title}</h2><span className="home-links">{model.addKey ? <a className="link" href={model.addKey}>创建密钥</a> : null}<a className="link" href={scope.href("keys")}>密钥与客户端</a></span></div>
    <ul className="rows">{model.keys.value.map(row => <KeyRow key={row.id} row={row} />)}</ul>
    {model.keyLimit ? <p className="sheet-foot">{KEY_CAP_RULE}，已达上限。</p> : null}
  </section>;
}

function Recent({ rows }: { readonly rows: MemberHomeModel["recent"] }) {
  const scope = useMemberScope();
  if (rows === undefined) return null;
  if (rows === null) return <p className="note" role="alert" data-recent-read-state="unknown">最近的记录暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>;
  return <section className="sheet" aria-labelledby="member-recent">
    <div className="sheet-head"><h2 id="member-recent">最近</h2><a className="link" href={scope.href("timeline")}>时间线</a></div>
    <TimelineList days={[{ label: "", rows }]} flat empty="最近 7 天没有记录。" />
  </section>;
}

/** `tools` is null when it could not be read; a delegated service account has none. */
export function MemberHomePage({ model, tools }: { readonly model: MemberHomeModel; readonly tools: RuntimeMemberModel | null }) {
  const scope = useMemberScope(), { service } = scope, home = scope.href("home");
  const step = model.step ? <Button asChild><a href={model.step.href}>{model.step.label}</a></Button> : null;
  return <>
    {service ? <Crumb /> : null}
    <PageHead title={service ? service.display_name : model.headline} identity={service ? "服务账号，密钥和额度与你的账号分开" : null} actions={step} />
    {service?.status === "disabled" ? <p className="note" data-service-disabled=""><Icon name="attention" /><span>账号已停用，密钥都不能使用，也不能创建或更换。已有的密钥仍可撤销，只有管理员能重新启用账号。</span></p> : null}
    {model.notes === null ? <p className="note" role="alert" data-attention-read-state="unknown">需要处理的事暂时无法读取。<a href={home}>重新读取</a></p>
      : model.notes.map(note => <p key={note.item} className="note warn" data-attention={note.item}><Icon name="attention" /><span><Sentence text={note.text} /></span></p>)}
    <Services model={model} />
    <div className="sheets home-sheets">
      <Keys model={model} />
      {tools === null ? <p className="note" role="alert" data-tools-read-state="unknown">我的工具暂时无法读取。<a href={home}>重新读取</a></p>
        : tools.installations.length ? <section className="sheet" aria-labelledby="member-tools">
          <div className="sheet-head"><h2 id="member-tools">我的工具</h2></div>
          <RuntimeServiceRows model={tools} />
        </section> : null}
      {model.delegated === null ? <p className="note" role="alert" data-delegated-read-state="unknown">我管理的服务账号暂时无法读取。<a href={home}>重新读取</a></p>
        : model.delegated.length ? <section className="sheet" aria-labelledby="member-delegated">
          <div className="sheet-head"><h2 id="member-delegated">我管理的服务账号</h2></div>
          <ul className="rows">{model.delegated.map(account => <li key={account.id}>
            <div className="grow"><p><a className={account.status === "active" ? "name" : "name quiet"} href={memberHref("home", undefined, account.id)} data-row-link="narrow" aria-label={`${account.display_name}（${account.id}）`}>{account.display_name}</a></p></div>
            {account.status === "active" ? null : <span className="quiet end">已停用</span>}
          </li>)}</ul>
        </section> : null}
      <Recent rows={model.recent} />
    </div>
  </>;
}

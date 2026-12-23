import { MEMBER_SECTIONS, memberHref, memberSectionViews, memberViewTitle, type MemberSection, type MemberView } from "../../member-href";
import { allowanceUsed, type MemberHomeModel } from "../../member-data";
import { serviceLabel } from "../../client-setup";
import { useMemberScope } from "../../member-scope";
import { formatNumber } from "../../format";
import type { RuntimeMemberModel } from "../../../runtime/oauth";
import { AttentionList } from "../attention-list";
import { Button } from "../components/button";
import { Icon } from "../icon";
import { PageTabs } from "../page-tabs";
import { StateWord } from "../state-word";
import { RuntimeServiceRows } from "./runtime";
import { TimelineList } from "../timeline-list";
import type { ReactNode } from "react";

/** A member page's heading and, in a section of several pages, its tabs. */
export function MemberPageHead({ section, view, action }: { readonly section: MemberSection; readonly view: MemberView; readonly action?: ReactNode }) {
  const scope = useMemberScope();
  const tabs = memberSectionViews(section, Boolean(scope.service));
  return <div className="member-heading">
    <header className="member-head">
      <h1>{MEMBER_SECTIONS[section].label}</h1>
      {action}
    </header>
    {tabs.length > 1 ? <PageTabs label={MEMBER_SECTIONS[section].label} current={view} tabs={tabs.map(tab => ({ id: tab, label: memberViewTitle(tab), href: scope.href(tab) }))} /> : null}
  </div>;
}

function Meter({ used, cap, label }: { readonly used: number; readonly cap: number | null; readonly label: string }) {
  if (cap === null || cap <= 0) return null;
  const share = Math.min(100, Math.max(0, used / cap * 100));
  return <span className="member-meter" role="img" aria-label={`${label}：已用 ${Math.round(share)}%`} data-full={share >= 100 ? "true" : undefined}><i style={{ width: `${share}%` }} /></span>;
}

/** `tools` is null when it could not be read; a delegated service account has none. */
export function MemberHomePage({ model, tools }: { readonly model: MemberHomeModel; readonly tools: RuntimeMemberModel | null }) {
  const scope = useMemberScope();
  const issue = model.canCreate ? <Button asChild><a href={`${scope.href("keys")}#member-key-form`}><Icon name="keys" />创建密钥</a></Button> : null;
  return <>
    <MemberPageHead section="home" view="home" action={issue} />
    <div className="page-grid">
      {model.attention?.length === 0 ? null : <section className="sheet span-12" aria-label="需要处理" data-member-attention="">
        {model.attention === null ? <p className="attention-none" role="alert">需要处理的事暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
          : <AttentionList items={model.attention} />}
      </section>}

      <section className="sheet span-12" aria-labelledby="member-services">
        <div className="sheet-head"><h2 id="member-services">{scope.service ? "服务" : "我的服务"}</h2>{model.resetAt ? <span className="caption">本月 · UTC · {model.resetAt.slice(0, 10)} 重置</span> : null}</div>
        <ul className="member-services">
          <li className="member-services-head" aria-hidden="true"><span>服务</span><span>现在</span><span>本月额度</span><span>{model.services.some(row => row.next) ? "下一步" : null}</span></li>
          {model.services.map(row => <li key={row.id} data-surface={row.id} data-service-reason={row.reason} data-latest-result={row.latest}>
            <span className="two-line"><strong>{serviceLabel(row.id)}</strong><span className="caption">{row.via}</span></span>
            <span className="two-line"><StateWord {...row.state} />{row.caption ? <span className="caption">{row.caption}</span> : null}</span>
            <span className="two-line"><span className="member-credit-value"><span className="member-cell-label">已用 / 上限：</span>{row.quota ? allowanceUsed(row.quota) : "无法读取"}</span>{row.quota?.mode === "limited" ? <Meter used={row.quota.consumed_credits} cap={row.quota.monthly_allowance} label={`${serviceLabel(row.id)} 本月额度`} /> : null}</span>
            {!row.next ? <span /> : row.next.primary ? <Button asChild variant="outline"><a href={row.next.href}>{row.next.label}</a></Button>
              : <a className="text-link" href={row.next.href}>{row.next.label}<Icon name="arrow" /></a>}
          </li>)}
        </ul>
      </section>

      {tools === null ? <p className="span-12" role="alert" data-tools-read-state="unknown">我的工具暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
        : tools.installations.length ? <section className="sheet span-12 member-tools" aria-labelledby="member-tools">
          <div className="sheet-head"><h2 id="member-tools">我的工具</h2></div>
          <RuntimeServiceRows model={tools} />
        </section> : null}

      <section className="sheet span-7" aria-labelledby="member-keys">
        <div className="sheet-head"><h2 id="member-keys">{scope.service ? "密钥" : "我的密钥"}</h2>{model.liveFamilies !== null ? <span className="caption">{formatNumber(model.liveFamilies)} / {formatNumber(model.familyCap)}</span> : null}</div>
        {!model.keys.known ? <p className="sheet-pad" role="alert" data-read-state="unknown">密钥暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
          : !model.keys.value.length ? <p className="sheet-pad">还没有有效的密钥。{model.canCreate && !model.services.some(row => row.reason === "expired") ? "创建一把密钥后，把它配置到客户端即可使用。" : null}</p>
          : <ul className="value-rows">{model.keys.value.map(key => <li key={key.id}>
            <span className="two-line"><a href={scope.href("keys", key.id)} data-row-link="narrow">{key.name}</a><span className="caption">{key.caption}</span></span>
            <span data-key-state={key.state.hook}><StateWord tone={key.state.tone} label={key.state.label} /></span>
          </li>)}</ul>}
        <div className="sheet-foot"><span/><a className="text-link" href={scope.href("keys")}>密钥与客户端<Icon name="arrow" /></a></div>
      </section>

      <section className="sheet span-5 member-recent" aria-labelledby="member-recent">
        <div className="sheet-head"><h2 id="member-recent">最近</h2><a className="text-link" href={scope.href("timeline")}>{scope.service ? "记录" : "我的记录"}<Icon name="arrow" /></a></div>
        {model.recent === null ? <p className="timeline-empty" role="alert">最近的记录暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
          : <TimelineList days={[{ label: "", rows: model.recent }]} flat empty="最近 7 天没有记录。" />}
      </section>

      {model.delegated === null ? <p className="span-12" role="alert" data-delegated-read-state="unknown">我管理的服务账号暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
        : model.delegated.length ? <section className="sheet span-12" aria-labelledby="member-delegated">
          <div className="sheet-head"><h2 id="member-delegated">我管理的服务账号</h2></div>
          <ul className="value-rows">{model.delegated.map(service => <li key={service.id}>
            <a href={memberHref("home", undefined, service.id)} data-row-link="narrow" aria-label={`${service.display_name}（${service.id}）`}>{service.display_name}</a>
            <StateWord tone={service.status === "active" ? "ok" : "no"} label={service.status === "active" ? "已启用" : "已停用"} />
          </li>)}</ul>
        </section> : null}
    </div>
  </>;
}

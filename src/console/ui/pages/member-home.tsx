import { MEMBER_SECTIONS, memberSectionViews, memberViewTitle, type MemberSection, type MemberView } from "../../member-href";
import { allowanceUsed, serviceLabel, type MemberCatalogModel, type MemberHomeModel } from "../../member-data";
import { useMemberScope } from "../../member-scope";
import { formatNumber } from "../../format";
import { Button } from "../components/button";
import { Icon } from "../icon";
import { StateWord, TimelineList } from "../timeline-list";
import type { ReactNode } from "react";

/** A member page's heading, its one sentence and, in a section of several pages, its tabs. */
/** The settings pages of a person's own space; a service account has only its keys. */
export const SETTINGS_INTRO = "你的密钥、客户端配置、个人订阅和工具。";

export function MemberPageHead({ section, view, intro, action }: { readonly section: MemberSection; readonly view: MemberView; readonly intro: string; readonly action?: ReactNode }) {
  const scope = useMemberScope();
  const tabs = memberSectionViews(section, Boolean(scope.service));
  return <div className="member-heading">
    <header className="member-head">
      <div><h1>{MEMBER_SECTIONS[section].label}</h1><p>{intro}</p></div>
      {action}
    </header>
    {tabs.length > 1 ? <nav className="member-tabs" aria-label={MEMBER_SECTIONS[section].label}>
      {tabs.map(tab => <a key={tab} href={scope.href(tab)} aria-current={tab === view ? "page" : undefined}>{memberViewTitle(tab)}</a>)}
    </nav> : null}
  </div>;
}

function Meter({ used, cap, label }: { readonly used: number; readonly cap: number | null; readonly label: string }) {
  if (cap === null || cap <= 0) return null;
  const share = Math.min(100, Math.max(0, used / cap * 100));
  return <span className="member-meter" role="img" aria-label={`${label}：已用 ${Math.round(share)}%`} data-full={share >= 100 ? "true" : undefined}><i style={{ width: `${share}%` }} /></span>;
}

export function MemberHomePage({ model }: { readonly model: MemberHomeModel }) {
  const scope = useMemberScope();
  const issue = model.canCreate ? <Button asChild><a href={`${scope.href("keys")}#member-key-form`}><Icon name="keys" />签发密钥</a></Button> : null;
  return <>
    <MemberPageHead section="home" view="home" intro={scope.service ? "这个服务账号现在能用什么，以及有什么需要你处理。" : "你现在能用什么，以及有什么需要你处理。"} action={issue} />
    <div className="page-grid">
      <section className="sheet span-12" aria-label="需要处理" data-member-attention="">
        {model.attention === null ? <p className="attention-none" role="alert">需要处理的事暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
          : !model.attention.length ? <p className="attention-none">现在没有需要你处理的事。</p>
          : <ul className="attention-list">{model.attention.map(item => <li key={item.id} data-attention={item.condition}>
            <div className="attention-body">
              <p className="eyebrow" data-tone={item.copy.tone}><Icon name={item.copy.tone === "bad" ? "close" : "attention"} /><span className="sr-only">{item.copy.tone === "bad" ? "不可用：" : "需要留意："}</span>{item.copy.object}</p>
              <h2>{item.copy.title}</h2>
              {item.copy.detail ? <p>{item.copy.detail}</p> : null}
              {item.copy.impact ? <p className="caption">{item.copy.impact}</p> : null}
            </div>
            {item.action ? <Button asChild variant={item.action.label.startsWith("连接") || item.action.label.startsWith("重新") ? "default" : "outline"}><a href={item.action.href}>{item.action.label}</a></Button> : <span />}
          </li>)}</ul>}
      </section>

      <section className="sheet span-12" aria-labelledby="member-services">
        <div className="sheet-head"><h2 id="member-services">{scope.service ? "服务" : "我的服务"}</h2>{model.resetAt ? <span className="caption">本月 · UTC · {model.resetAt.slice(0, 10)} 重置</span> : null}</div>
        <ul className="member-services">
          <li className="member-services-head" aria-hidden="true"><span>服务</span><span>现在</span><span>本月额度</span><span>下一步</span></li>
          {model.services.map(row => <li key={row.id} data-surface={row.id} data-service-reason={row.reason}>
            <span className="two-line"><strong>{serviceLabel(row.id)}</strong><span className="caption">{row.via ? `经 ${row.via}` : "没有有效密钥"}</span></span>
            <span className="two-line"><StateWord {...row.state} /><span className="caption">{row.caption}</span></span>
            <span className="two-line"><span className="member-credit-value"><span className="sr-only">已用 / 上限：</span>{row.quota ? allowanceUsed(row.quota) : "无法读取"}</span>{row.quota?.mode === "limited" ? <Meter used={row.quota.consumed_credits} cap={row.quota.monthly_allowance} label={`${serviceLabel(row.id)} 本月额度`} /> : null}</span>
            {row.next.primary ? <Button asChild variant="outline"><a href={row.next.href}>{row.next.label}</a></Button>
              : <a className="text-link" href={row.next.href}>{row.next.label}<Icon name="arrow" /></a>}
          </li>)}
        </ul>
      </section>

      <section className="sheet span-7" aria-labelledby="member-keys">
        <div className="sheet-head"><h2 id="member-keys">{scope.service ? "密钥" : "我的密钥"}</h2>{model.keys.known ? <span className="caption">{formatNumber(model.liveFamilies)} / {formatNumber(model.familyCap)}</span> : null}</div>
        {!model.keys.known ? <p className="sheet-pad" role="alert" data-read-state="unknown">密钥暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
          : !model.keys.value.length ? <p className="sheet-pad">还没有有效的密钥。{model.canCreate ? "签发一把密钥后，把它配置到客户端即可使用。" : null}</p>
          : <ul className="value-rows">{model.keys.value.map(key => <li key={key.id}>
            <span className="two-line"><a href={scope.href("keys", key.id)}>{key.name}</a><span className="caption">{key.caption}</span></span>
            <StateWord {...key.state} />
          </li>)}</ul>}
        <div className="sheet-foot"><span className="caption">密钥只在签发时显示一次。</span><a className="text-link" href={scope.href("keys")}>密钥与客户端<Icon name="arrow" /></a></div>
      </section>

      <section className="sheet span-5 member-recent" aria-labelledby="member-recent">
        <div className="sheet-head"><h2 id="member-recent">最近</h2><a className="text-link" href={scope.href("timeline")}>{scope.service ? "记录" : "我的记录"}<Icon name="arrow" /></a></div>
        {model.recent === null ? <p className="timeline-empty" role="alert">最近的记录暂时无法读取。</p>
          : <TimelineList days={[{ label: "", rows: model.recent }]} flat empty="最近 7 天没有记录。" />}
      </section>

      {model.delegated === null ? <p className="span-12" role="alert" data-delegated-read-state="unknown">我管理的服务账号暂时无法读取。<a href={scope.href("home")}>重新读取</a></p>
        : model.delegated.length ? <section className="sheet span-12" aria-labelledby="member-delegated">
          <div className="sheet-head"><h2 id="member-delegated">我管理的服务账号</h2></div>
          <ul className="value-rows">{model.delegated.map(service => <li key={service.id}>
            <a href={`/me/service-accounts/${encodeURIComponent(service.id)}?view=home`} aria-label={`${service.display_name}（${service.id}）`}>{service.display_name}</a>
            <StateWord tone={service.status === "active" ? "ok" : "no"} label={service.status === "active" ? "已启用" : "已停用"} />
          </li>)}</ul>
        </section> : null}
    </div>
  </>;
}

/** Until the shared operations catalog takes a member scope, this page names the services the
 * member's keys reach and how. */
export function MemberCatalogPage({ model }: { readonly model: MemberCatalogModel }) {
  const scope = useMemberScope();
  return <>
    <MemberPageHead section="catalog" view="catalog" intro={scope.service ? "这个服务账号的密钥现在能调用哪些服务。" : "你的密钥现在能调用哪些服务。"} />
    <div className="page-grid">
      <section className="sheet span-12" aria-labelledby="member-catalog">
        <div className="sheet-head"><h2 id="member-catalog">{scope.service ? "密钥可用的服务" : "我的密钥可用的服务"}</h2></div>
        {model.services.length ? <ul className="value-rows">{model.services.map(service => <li key={`${service.id}:${service.via}`} data-surface={service.id}>
          <span className="two-line"><strong>{serviceLabel(service.id)}</strong><span className="caption">经 {service.via} · {formatNumber(service.keys)} 把密钥</span></span>
          <span className="caption">{formatNumber(service.operations)} 个操作</span>
        </li>)}</ul> : <p className="sheet-pad">还没有有效的密钥，所以没有可调用的服务。<a href={scope.href("keys")}>签发密钥</a></p>}
        <div className="sheet-foot"><span className="caption">每个操作的协议、是否计额度和你最近的调用结果，会在接口目录里逐项列出。</span></div>
      </section>
    </div>
  </>;
}

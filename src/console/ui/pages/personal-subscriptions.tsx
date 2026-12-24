import type { ReactNode } from "react";
import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber } from "../../format";
import { memberHref, memberLocationHref } from "../../member-href";
import { ActionMenu, ActionMenuItem } from "../components/action-menu";
import { Button } from "../components/button";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes } from "../fields";
import { SubscriptionAllowanceIsland } from "../islands";
import { MemberPageHead } from "../member-head";
import { Crumb } from "../crumb";
import { PageHead } from "../page-parts";
import { StateWord } from "../state-word";
import { subscriptionPlanId } from "../subscription-allowance";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
type Connection = Model["connections"][number];

/** Why ChatGPT no longer serves this connection, and what brings it back. */
const CAUSE = {
  relay_login: { state: "你的 Relay 登录变更过", next: "需要用同一 ChatGPT 账号重新授权。" },
  authorization: { state: "ChatGPT 授权已失效", next: "用同一账号重新授权即可恢复。" }
} as const;

/** Which ChatGPT account a sheet is about. A member's only connection needs no more than its heading while its email is unknown. */
const account = ({ id, name, email }: Connection, all: Model["connections"]): string | null => email ? name : all.length > 1 ? id.slice(-8) : null;

function Connect({ label, first = false }: { readonly label: string; readonly first?: boolean }) {
  return <form method="post" action="/me/credentials/connect"><Button type="submit" variant={first ? "default" : "outline"}>{label}</Button></form>;
}

/** The keys that use a connection, and what each sent through it in the counted period. */
function Keys({ keys, counted }: { readonly keys: Connection["keys"]; readonly counted: string }) {
  return <table className="ledger plan-keys">
    <thead><tr><th scope="col">使用它的密钥</th><th scope="col" className="num">{counted}</th></tr></thead>
    <tbody>{keys.map(key => <tr key={key.id}>
      <th scope="row"><a className={key.key_prefix ? "name" : "name quiet"} href={memberHref("keys", key.id)} data-row-link="narrow">{key.name}</a>{key.key_prefix ? null : <p className="sub">已不使用此连接</p>}</th>
      <td className={key.requests === null ? "num quiet" : "num"} data-label={`这把密钥 ${counted}`}>{key.requests === null ? "暂时无法读取" : formatNumber(key.requests)}</td>
    </tr>)}</tbody>
  </table>;
}

/** `first`: the first connection that needs its owner, whose button is the page's one filled action. */
function Subscription({ connection, detail, counted, first }: { readonly connection: Connection; readonly detail: string | null; readonly counted: string; readonly first: boolean }) {
  const { id, generation, status, cause, keys } = connection;
  const endpoint = "/me/credentials/" + encodeURIComponent(id);
  const name = detail ? `ChatGPT（${detail}）` : "ChatGPT";
  const confirmation = {
    primary: `断开「${name}」？`,
    details: "使用此连接的密钥将不能再发出新的 Codex 请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
  };
  const blocked = keys.some(key => key.key_prefix !== null);
  const answer: ReactNode = status === "active" ? <SubscriptionAllowanceIsland control={{ id, generation }} />
    : status === "disconnected" ? <div className="sheet-body plan-stopped" role="status" data-connection-recovery="disconnected">
      <p className="state">已断开</p>
      <p>用同一账号重新授权即可恢复。断开没有撤销 ChatGPT 中的授权，可在 <a className="link" href="https://chatgpt.com/" rel="noreferrer">ChatGPT</a> 的「设置 → 安全与登录 → 使用 ChatGPT 登录」中撤销。</p>
    </div> : <div className="sheet-body plan-stopped" role="status" data-connection-recovery="reauth_required" data-recovery-cause={cause}>
      <p><StateWord tone="bad" label={cause ? CAUSE[cause].state : "需要重新授权"} /></p>
      {cause ? <p>{CAUSE[cause].next}</p> : null}
      {blocked ? <p>在此之前，使用它的密钥不能发出 Codex 请求。</p> : null}
    </div>;
  const uses = keys.length || status === "active" ? <div>
    {keys.length ? <Keys keys={keys} counted={counted} /> : null}
    {status === "active" ? <p className="sheet-foot"><a className="link" href={memberLocationHref("keys", { client: "codex", connection: id }) + "#member-key-form"}>创建 Codex 密钥</a></p> : null}
  </div> : null;
  return <section className="sheet" id={id} tabIndex={-1} aria-labelledby={`${id}-name`} data-connection-status={status}>
    <div className="sheet-head plan-head">
      <div id={`${id}-name`} className="plan-name"><h2>ChatGPT<span id={subscriptionPlanId(id)} /></h2>{detail ? <> <span className="quiet">{detail}</span></> : null}</div>
      <div className="plan-actions">
        {status === "active" ? null : <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant={first ? "default" : "outline"}>重新授权</Button></form>}
        {status === "disconnected" ? null : <ActionMenu id={`${id}-manage`} name={name}>
          {status === "active" ? <form method="post" action={endpoint + "/reconnect"}><ActionMenuItem icon="refresh">重新授权</ActionMenuItem></form> : null}
          <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
            <input type="hidden" name="confirm" value="1" />
            <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
            <ActionMenuItem icon="disconnect" danger>断开连接</ActionMenuItem>
          </form>
        </ActionMenu>}
      </div>
    </div>
    {uses ? <div className="halves">{answer}{uses}</div> : answer}
  </section>;
}

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  const { connections } = model;
  const since = model.countedFrom ? `${Number(model.countedFrom.slice(5, 7))} 月 ${Number(model.countedFrom.slice(8))} 日起` : `近 ${model.retentionDays} 天`;
  const sorted = [...connections].sort((a, b) => Number(b.status === "reauth_required") - Number(a.status === "reauth_required"));
  return <>
    <MemberPageHead section="settings" view="credentials" action={connections.length ? <Connect label="连接另一个 ChatGPT 账号" /> : null} />
    {connections.length ? sorted.map((connection, index) => <Subscription key={connection.id} connection={connection} detail={account(connection, connections)} counted={`${since}经 Relay 的请求`} first={index === 0 && connection.status === "reauth_required"} />)
      : <section className="sheet" aria-label="连接 ChatGPT"><div className="sheet-body">
        <p>连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>
        <Connect label="连接 ChatGPT" first />
      </div></section>}
  </>;
}

const CANCEL_FORM = "cancel-authorization";

/** Two steps: sign in at ChatGPT, then hand the callback address back. */
export function PersonalSubscriptionAuthorization({ pending }: {
  readonly pending: Awaited<ReturnType<typeof startPersonalSignIn>>;
}) {
  const { reconnects } = pending;
  return <div className="member-body">
    <Crumb steps={[{ label: "个人订阅", href: memberHref("credentials") }]} />
    <PageHead title={reconnects ? "重新授权 ChatGPT" : "授权 ChatGPT"} identity={reconnects ? reconnects.name : null} />
    <section className="sheet" aria-label="授权步骤">
      <ol className="steps">
        <li><span aria-hidden="true">1</span><div className="fields plan-step">
          <p>{reconnects ? "登录这条连接原来的 ChatGPT 账号。授权其他账号不能恢复它。" : "在新标签页登录要连接的 ChatGPT 账号。"}</p>
          <div><Button asChild><a href={pending.authorizeUrl} target="_blank" rel="noopener noreferrer">打开 ChatGPT 授权</a></Button></div>
        </div></li>
        <li><span aria-hidden="true">2</span><form className="fields plan-step" method="post" action="/me/credentials/complete">
          <p>授权完成后，复制浏览器地址栏中的完整回调地址。本机页面无法打开时，也请复制该地址。</p>
          <ReturnField href={memberHref("credentials")} />
          <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true,
            autoComplete: "off", maxLength: 4096, placeholder: pending.redirectUri }} />
          <div className="plan-actions">
            <Button type="submit" variant="outline">提交授权</Button>
            <Button type="submit" variant="ghost" form={CANCEL_FORM}>取消</Button>
          </div>
        </form></li>
      </ol>
      <form id={CANCEL_FORM} method="post" action="/me/credentials/cancel">
        <ReturnField href={memberHref("credentials")} /><input type="hidden" name="state" value={pending.state} />
      </form>
    </section>
  </div>;
}

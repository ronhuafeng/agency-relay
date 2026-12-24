import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber, personalConnectionLabel } from "../../format";
import { memberHref, memberLocationHref } from "../../member-href";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes } from "../fields";
import { SubscriptionAllowanceIsland } from "../islands";
import { Icon } from "../icon";
import { StateWord } from "../state-word";
import { subscriptionPlanId } from "../subscription-allowance";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const STATUS = {
  active: { tone: "ok", label: "已连接" }, disconnected: { tone: "no", label: "已断开" }, reauth_required: { tone: "bad", label: "需要重新授权" }
} as const;

const CAUSE = {
  relay_login: "你的 Relay 登录变更过，需要用同一 ChatGPT 账号重新授权。",
  authorization: "ChatGPT 授权已失效，用同一账号重新授权即可恢复。"
} as const;

/** Which ChatGPT account a card is about: its email, and part of the connection's ID only where that is not enough. */
function account({ id, email }: Model["connections"][number], all: Model["connections"]): string | null {
  const shared = all.some(other => other.id !== id && other.email === email);
  return [email, shared ? id.slice(-8) : null].filter(Boolean).join(" · ") || null;
}

function Subscription({ connection, detail, period }: { readonly connection: Model["connections"][number]; readonly detail: string | null; readonly period: string }) {
  const { id, generation, status, cause, keys } = connection;
  const endpoint = "/me/credentials/" + encodeURIComponent(id);
  const name = detail ? `ChatGPT（${detail}）` : "ChatGPT";
  const confirmation = {
    primary: `断开「${name}」？`,
    details: "使用此连接的密钥将不能再发出新的 Codex 请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
  };
  const reconnect = <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant={status === "reauth_required" ? "default" : "outline"}>重新授权</Button></form>;
  const blocked = keys.some(key => key.key_prefix !== null);
  return <section className="sheet" id={id} tabIndex={-1} aria-labelledby={`${id}-name`} data-connection-status={status}>
    <div className="sheet-head subscription-head">
      <div className="subscription-name"><h2 id={`${id}-name`}><span>ChatGPT<span id={subscriptionPlanId(id)} /></span>{detail ? <> <span className="caption">{detail}</span></> : null}</h2><StateWord {...STATUS[status]} /></div>
      {status === "disconnected" ? null : <div>
        <Button type="button" variant="outline" popoverTarget={`${id}-manage`} aria-label={`管理 ${name}`}>管理<Icon name="expand" /></Button>
        <div id={`${id}-manage`} popover="auto" className="action-menu" role="group" aria-label={`管理 ${name}`}>
          {status === "active" ? reconnect : null}
          <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
            <input type="hidden" name="confirm" value="1" />
            <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
            <Button type="submit" variant="danger">断开连接</Button>
          </form>
        </div>
      </div>}
    </div>
    {status === "active" ? null : <div className="sheet-pad subscription-recovery">
      {status === "disconnected" ? <p role="status" data-connection-recovery="disconnected">
        用同一账号重新授权即可恢复。断开没有撤销 ChatGPT 中的授权，可在 <a href="https://chatgpt.com/" rel="noreferrer">ChatGPT</a> 的「设置 → 安全与登录 → 使用 ChatGPT 登录」中撤销。
      </p> : <p role="status" data-connection-recovery="reauth_required" data-recovery-cause={cause}>
        {cause ? CAUSE[cause] : null}{blocked ? "在此之前，使用它的密钥不能发出 Codex 请求。" : null}
      </p>}
      {reconnect}
    </div>}
    {status === "active" ? <SubscriptionAllowanceIsland control={{id, generation}} /> : null}
    {keys.length || status === "active" ? <ul className="value-rows subscription-keys" aria-label="使用此连接的密钥">
      {keys.map(key => <li key={key.id}>
        <span><a href={memberHref("keys", key.id)} data-row-link="narrow">{key.name}</a>{key.key_prefix ? null : <span className="caption"> · 已不使用此连接</span>}</span>
        <span className="caption">{key.requests === null ? "请求数暂时无法读取" : `${period}经 Relay ${formatNumber(key.requests)} 次请求`}</span>
      </li>)}
      {status === "active" ? <li><a href={memberLocationHref("keys", {client: "codex", connection: id})+"#member-key-form"} data-row-link="narrow"><Icon name="plus" />创建 Codex 密钥</a></li> : null}
    </ul> : null}
  </section>;
}

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  // The settings heading and its 个人订阅 tab name this page.
  if (!model.connections.length) return <section className="sheet" aria-label="连接 ChatGPT"><div className="sheet-pad subscription-recovery">
    <p>连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>
    <form method="post" action="/me/credentials/connect"><Button type="submit">连接 ChatGPT</Button></form>
  </div></section>;
  const period = model.countedFrom ? `${Number(model.countedFrom.slice(5, 7))} 月 ${Number(model.countedFrom.slice(8))} 日起` : `近 ${model.retentionDays} 天`;
  return <div className="view-stack">
    {[...model.connections].sort((a,b)=>Number(b.status==="reauth_required")-Number(a.status==="reauth_required"))
      .map(connection => <Subscription key={connection.id} connection={connection} detail={account(connection, model.connections)} period={period} />)}
    <form method="post" action="/me/credentials/connect"><Button type="submit" variant="outline">连接另一个 ChatGPT 账号</Button></form>
  </div>;
}

export function PersonalSubscriptionAuthorization({ pending }: {
  readonly pending: Awaited<ReturnType<typeof startPersonalSignIn>>;
}) {
  return <>
    <h1 className="sr-only">个人订阅</h1>
    <Card>
      <CardHeader><CardTitle><h2>{pending.reconnects ? `重新授权 ${personalConnectionLabel(pending.reconnects)}` : "授权 ChatGPT"}</h2></CardTitle></CardHeader>
      <CardContent className="view-stack">
        {pending.reconnects ? <p>请登录这条连接原来的 ChatGPT 账号。授权其他账号不能恢复它。</p> : null}
        <p><Button asChild><a href={pending.authorizeUrl} target="_blank" rel="noopener noreferrer">打开 ChatGPT 授权</a></Button></p>
        <p>授权完成后，复制浏览器地址栏中的完整回调地址。本机页面无法打开时，也请复制该地址。</p>
        <form className="board-form" method="post" action="/me/credentials/complete">
          <ReturnField href={memberHref("credentials")} />
          <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true,
            autoComplete: "off", maxLength: 4096, placeholder: pending.redirectUri }} />
          <Button type="submit" variant="outline">提交授权</Button>
        </form>
        <form method="post" action="/me/credentials/cancel">
          <ReturnField href={memberHref("credentials")} /><input type="hidden" name="state" value={pending.state} />
          <Button type="submit" variant="outline">取消</Button>
        </form>
      </CardContent>
    </Card>
  </>;
}

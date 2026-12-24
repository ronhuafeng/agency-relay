import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber, personalConnectionLabel } from "../../format";
import { memberHref, memberLocationHref } from "../../member-href";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes } from "../fields";
import { SubscriptionAllowanceIsland } from "../islands";
import { StateWord } from "../state-word";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const STATUS = {
  active: { tone: "ok", label: "已连接" }, disconnected: { tone: "no", label: "已断开" }, reauth_required: { tone: "bad", label: "需要重新授权" }
} as const;

const CAUSE = {
  relay_login: "你的 Relay 登录邮箱或账号状态变更过，需要重新确认这条连接。",
  authorization: "ChatGPT 授权已失效。"
} as const;

/** What went through the member's own subscriptions; a count that was not recorded is never shown as zero. */
function SubscriptionUsage({ tokens, days, allowance }: { readonly tokens: Model["tokens"]; readonly days: number; readonly allowance: boolean }) {
  const state = tokens === null ? "unread" : !tokens.requests ? "none" : !tokens.measured ? "unavailable" : "recorded";
  return <p className="caption" data-usage-tokens={state}>
    {tokens === null ? "用量暂时无法读取。" : !tokens.requests ? `近 ${days} 天没有经 Relay 使用个人订阅创建模型响应。` : <>
      近 {days} 天经 Relay 使用个人订阅创建模型响应：{tokens.measured ? `${formatNumber(tokens.total)} 令牌` : "令牌未记录"}
      {tokens.measured < tokens.requests && tokens.measured ? `，已记录 ${formatNumber(tokens.measured)}/${formatNumber(tokens.requests)} 次请求` : ""}。</>}{allowance ? "剩余额度由 ChatGPT 报告，包含不经过 Relay 的使用。" : null}
  </p>;
}

function Subscription({ connection, period }: { readonly connection: Model["connections"][number]; readonly period: string }) {
  const { id, generation, status, cause, keys } = connection;
  const endpoint = "/me/credentials/" + encodeURIComponent(id);
  const name = personalConnectionLabel(connection);
  const confirmation = {
    primary: `断开「${name}」？`,
    details: "使用此连接的密钥将不能再发出新的 Codex 请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
  };
  const reconnect = <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant={status === "reauth_required" ? "default" : "outline"}>重新授权</Button></form>;
  return <section className="sheet" id={id} tabIndex={-1} aria-labelledby={`${id}-name`} data-connection-status={status}>
    <div className="sheet-head">
      <div className="subscription-name"><h2 id={`${id}-name`}>{name}</h2><StateWord {...STATUS[status]} />
        {connection.email ? null : <span className="caption">未记录登录邮箱</span>}</div>
      {status === "active" ? <Button asChild variant="outline"><a href={memberLocationHref("keys", {client: "codex", connection: id})+"#member-key-form"}>创建 Codex 密钥</a></Button> : null}
    </div>
    {status === "active" ? null : <div className="sheet-pad subscription-recovery">
      {status === "disconnected" ? <p role="status" data-connection-recovery="disconnected">
        Relay 已停止使用此连接。重新授权同一账号即可恢复；要撤销授权，请在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」操作。
        {" "}<a href="https://chatgpt.com/" rel="noreferrer">打开 ChatGPT</a>
      </p> : <p role="status" data-connection-recovery="reauth_required" data-recovery-cause={cause}>
        {cause ? CAUSE[cause] : null}使用此连接的密钥暂时不能发出 Codex 请求，也不会改用团队连接。重新授权同一 ChatGPT 账号即可恢复，其他账号不行。
      </p>}
      {reconnect}
    </div>}
    {status === "active" ? <SubscriptionAllowanceIsland control={{id, generation}} /> : null}
    {keys.length ? <Table className="subscription-keys" aria-label="使用此连接的密钥">
      <TableHeader><TableRow><TableHead scope="col">密钥</TableHead><TableHead scope="col" className="number">{period}请求</TableHead></TableRow></TableHeader>
      <TableBody>{keys.map(key => <TableRow key={key.id}>
        <TableCell><a href={memberHref("keys", key.id)}>{key.name}</a>{key.key_prefix ? <> <code>{key.key_prefix}</code></> : <span className="caption"> · 已不使用此连接</span>}</TableCell>
        <TableCell className="number">{key.requests === null ? "—" : formatNumber(key.requests)}</TableCell>
      </TableRow>)}</TableBody>
    </Table> : status === "disconnected" ? null : <p className="sheet-pad subscription-empty">没有密钥使用此连接。</p>}
    {status === "disconnected" ? null : <div className="sheet-foot">
      <span className="caption">{status === "active" ? "请求持续失败时，重新授权同一账号。" : null}</span>
      <div className="subscription-actions">
        {status === "active" ? reconnect : null}
        <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
          <input type="hidden" name="confirm" value="1" />
          <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
          <Button type="submit" variant="danger">断开连接</Button>
        </form>
      </div>
    </div>}
  </section>;
}

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  // The settings heading and its 个人订阅 tab name this page.
  if (!model.connections.length) return <section className="sheet" aria-label="连接 ChatGPT"><div className="sheet-pad subscription-recovery">
    <p>连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>
    <form method="post" action="/me/credentials/connect"><Button type="submit">连接 ChatGPT</Button></form>
  </div></section>;
  const period = model.countedFrom ? `${Number(model.countedFrom.slice(5, 7))} 月 ${Number(model.countedFrom.slice(8))} 日起的` : `近 ${model.retentionDays} 天`;
  return <div className="view-stack">
    <div className="subscription-overview"><SubscriptionUsage tokens={model.tokens} days={model.retentionDays} allowance={model.connections.some(connection => connection.status === "active")} />
      <form method="post" action="/me/credentials/connect"><Button type="submit" variant="outline">连接另一个 ChatGPT 账号</Button></form></div>
    {[...model.connections].sort((a,b)=>Number(b.status==="reauth_required")-Number(a.status==="reauth_required"))
      .map(connection => <Subscription key={connection.id} connection={connection} period={period} />)}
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

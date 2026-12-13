import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber } from "../../format";
import { memberHref } from "../../member-href";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, Field, confirmationAttributes } from "../fields";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const statusLabel = { active: "已连接", disconnected: "已断开", reauth_required: "需要重新授权" } as const;

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  const connect = <section className="subscription-entry"><div><h2>个人 ChatGPT 连接</h2><p className="lede">连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p></div>
    {model.configured ?
      <form method="post" action="/me/subscriptions/connect"><Button type="submit">连接 ChatGPT</Button></form> :
      <p role="status">当前环境未开放 ChatGPT 订阅接入。</p>}</section>;
  return <div className="view-stack">
    <header className="page-head"><h1>我的订阅</h1>
    </header>
    {!model.connections.length && connect}
    <p className="caption">这里只统计经 Relay 的请求。ChatGPT 订阅剩余额度：上游未提供。</p>
    {[...model.connections].sort((a,b)=>Number(b.status==="reauth_required")-Number(a.status==="reauth_required")).map(connection => {
      const endpoint = "/me/subscriptions/" + encodeURIComponent(connection.id);
      const disconnected = connection.status === "disconnected";
      const confirmation = {
        primary: `断开「${connection.label}」？`,
        details: "Relay 会停止接受所列密钥的新请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
      };
      return <Card key={connection.id}>
        <CardHeader><CardTitle><h2>{connection.label}</h2></CardTitle><Badge data-tone={connection.status === "active" ? "ok" : undefined}>{statusLabel[connection.status]}</Badge></CardHeader>
        <CardContent>
          {model.configured && connection.status==="active" &&
            <Button asChild variant="outline"><a href={memberHref("keys")+"&client=codex&connection="+encodeURIComponent(connection.id)+"#member-key-form"}>创建 Codex 密钥</a></Button>}
          <h3>关联的有效密钥</h3>
          {connection.activeKeys.length ? <ul>{connection.activeKeys.map(key =>
            <li key={key.id}><a href={memberHref("keys", key.id)}>{key.name ?? key.key_prefix}</a> <code>{key.key_prefix}</code></li>)}</ul> : <p>没有关联的有效密钥。</p>}
          {connection.usage.length ? <Table aria-label="此连接经 Relay 记录的用量">
            <TableHeader><TableRow><TableHead>密钥</TableHead><TableHead>已记录请求</TableHead><TableHead>已记录 token</TableHead><TableHead>计量覆盖</TableHead></TableRow></TableHeader>
            <TableBody>{connection.usage.map(row => <TableRow key={row.keyId}>
              <TableCell><a href={memberHref("keys", row.keyId)}>{row.keyName ?? "未命名密钥"}</a></TableCell>
              <TableCell>{formatNumber(row.requests)}</TableCell>
              <TableCell>{row.totalTokens === null ? "未取得" : formatNumber(row.totalTokens)}</TableCell>
              <TableCell>{formatNumber(row.measured)} / {formatNumber(row.requests)}</TableCell>
            </TableRow>)}</TableBody>
          </Table> : <p className="caption">没有当前保留期内的用量记录。</p>}
          {disconnected ? <p role="status">
            Relay 已停止使用此连接。你可以重新授权同一账号，或在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」撤销授权。
            <a href="https://chatgpt.com/" rel="noreferrer"> 打开 ChatGPT</a>
          </p> : null}
          <div className="person-form-actions">
            {model.configured ? <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant="outline">重新授权</Button></form> : null}
            {!disconnected ? <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
              <input type="hidden" name="confirm" value="1" />
              <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
              <Button type="submit" variant="destructive" data-variant="destructive">断开连接</Button>
            </form> : null}
          </div>
        </CardContent>
      </Card>;
    })}
    {model.connections.length>0 && connect}
  </div>;
}

export function PersonalSubscriptionAuthorization({ pending }: {
  readonly pending: Awaited<ReturnType<typeof startPersonalSignIn>>;
}) {
  return <>
    <header className="page-head"><h1>我的订阅</h1></header>
    <Card>
      <CardHeader><CardTitle><h2>授权 ChatGPT</h2></CardTitle></CardHeader>
      <CardContent>
        <Button asChild><a href={pending.authorizeUrl} target="_blank" rel="noopener noreferrer">打开 ChatGPT 授权</a></Button>
        <p>授权完成后，复制浏览器地址栏中的完整回调地址。本机页面无法打开时，也请复制该地址。</p>
        <form className="board-form" method="post" action="/me/subscriptions/complete">
          <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true,
            autoComplete: "off", maxLength: 4096, placeholder: pending.redirectUri }} />
          <Button type="submit">提交授权</Button>
        </form>
        <form method="post" action="/me/subscriptions/cancel">
          <input type="hidden" name="state" value={pending.state} />
          <Button type="submit" variant="outline">取消</Button>
        </form>
      </CardContent>
    </Card>
  </>;
}

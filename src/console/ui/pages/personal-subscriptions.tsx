import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber } from "../../format";
import { memberHref, memberLocationHref } from "../../member-href";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, Field, confirmationAttributes } from "../fields";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const statusLabel = { active: "已连接", disconnected: "已断开", reauth_required: "需要重新授权" } as const;

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  const connected = model.connections.length > 0;
  // Connecting is the page's primary action only until a connection exists.
  const connect = <Card className="subscription-connect">
    <CardContent><p>连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>
      <form method="post" action="/me/credentials/connect"><Button type="submit" variant={connected ? "outline" : "default"}>连接 ChatGPT</Button></form></CardContent></Card>;
  // The Settings tab names this page; the heading stays for assistive navigation.
  return <div className="view-stack">
    <h1 className="sr-only">我的订阅</h1>
    {!connected && connect}
    {connected && <p className="caption" data-plan-allowance="unavailable">这里只统计经 Relay 的请求。ChatGPT 订阅剩余额度：上游未提供。</p>}
    {[...model.connections].sort((a,b)=>Number(b.status==="reauth_required")-Number(a.status==="reauth_required")).map(connection => {
      const endpoint = "/me/credentials/" + encodeURIComponent(connection.id);
      const disconnected = connection.status === "disconnected";
      const confirmation = {
        primary: `断开「${connection.label}」？`,
        details: "Relay 会停止接受所列密钥的新请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
      };
      return <Card key={connection.id}>
        <CardHeader><CardTitle><h2>{connection.label}</h2></CardTitle><Badge data-tone={connection.status === "active" ? "ok" : undefined}>{statusLabel[connection.status]}</Badge></CardHeader>
        <CardContent>
          {connection.status==="active" &&
            <Button asChild variant="outline"><a href={memberLocationHref("keys", {client: "codex", connection: connection.id})+"#member-key-form"}>创建 Codex 密钥</a></Button>}
          <h3>关联的有效密钥</h3>
          {connection.activeKeys.length ? <ul>{connection.activeKeys.map(key =>
            <li key={key.id}><a href={memberHref("keys", key.id)}>{key.name ?? key.key_prefix}</a> <code>{key.key_prefix}</code></li>)}</ul> : <p>没有关联的有效密钥。</p>}
          {connection.usage.length ? <Table aria-label="此连接经 Relay 记录的用量">
            <TableHeader><TableRow><TableHead>密钥</TableHead><TableHead>已记录请求</TableHead><TableHead>已记录 token</TableHead><TableHead>计量覆盖</TableHead></TableRow></TableHeader>
            <TableBody>{connection.usage.map(row => <TableRow key={row.keyId}>
              <TableCell><a href={memberHref("keys", row.keyId)}>{row.keyName ?? "未命名密钥"}</a></TableCell>
              <TableCell>{formatNumber(row.requests)}</TableCell>
              <TableCell data-usage-tokens={row.totalTokens === null ? "unavailable" : "recorded"}>{row.totalTokens === null ? "未取得" : formatNumber(row.totalTokens)}</TableCell>
              <TableCell>{formatNumber(row.measured)} / {formatNumber(row.requests)}</TableCell>
            </TableRow>)}</TableBody>
          </Table> : <p className="caption">没有当前保留期内的用量记录。</p>}
          {disconnected ? <p role="status" data-connection-recovery="disconnected">
            Relay 已停止使用此连接。你可以重新授权同一账号，或在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」撤销授权。
            <a href="https://chatgpt.com/" rel="noreferrer"> 打开 ChatGPT</a>
          </p> : connection.status === "reauth_required" ? <p role="status" data-connection-recovery="reauth_required">
            登录信息变化或授权失效后，Relay 不会用此连接处理请求，所列密钥也不会改用组织连接。重新授权同一 ChatGPT 账号即可恢复；授权其他账号不会接管这些密钥。
          </p> : null}
          <div className="person-form-actions">
            <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant="outline">重新授权</Button></form>
            {!disconnected ? <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
              <input type="hidden" name="confirm" value="1" />
              <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
              <Button type="submit" variant="destructive" data-variant="destructive">断开连接</Button>
            </form> : null}
          </div>
        </CardContent>
      </Card>;
    })}
    {connected && connect}
  </div>;
}

export function PersonalSubscriptionAuthorization({ pending }: {
  readonly pending: Awaited<ReturnType<typeof startPersonalSignIn>>;
}) {
  return <>
    <h1 className="sr-only">我的订阅</h1>
    <Card>
      <CardHeader><CardTitle><h2>授权 ChatGPT</h2></CardTitle></CardHeader>
      <CardContent>
        <Button asChild><a href={pending.authorizeUrl} target="_blank" rel="noopener noreferrer">打开 ChatGPT 授权</a></Button>
        <p>授权完成后，复制浏览器地址栏中的完整回调地址。本机页面无法打开时，也请复制该地址。</p>
        <form className="board-form" method="post" action="/me/credentials/complete">
          <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true,
            autoComplete: "off", maxLength: 4096, placeholder: pending.redirectUri }} />
          <Button type="submit">提交授权</Button>
        </form>
        <form method="post" action="/me/credentials/cancel">
          <input type="hidden" name="state" value={pending.state} />
          <Button type="submit" variant="outline">取消</Button>
        </form>
      </CardContent>
    </Card>
  </>;
}

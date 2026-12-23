import type { readPersonalSubscriptions, startPersonalSignIn } from "../../../codex/personal-subscriptions";
import { formatNumber, personalConnectionLabel } from "../../format";
import { memberHref, memberLocationHref } from "../../member-href";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes } from "../fields";
import { StateWord } from "../state-word";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const STATUS = {
  active: { tone: "ok", label: "已连接" }, disconnected: { tone: "no", label: "已断开" }, reauth_required: { tone: "bad", label: "需要重新授权" }
} as const;

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  const connected = model.connections.length > 0;
  // Connecting is the page's primary action only until a connection exists.
  const connect = <Card className="subscription-connect">
    <CardContent>{connected ? null : <p>连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>}
      <form method="post" action="/me/credentials/connect"><Button type="submit" variant={connected ? "outline" : "default"}>连接 ChatGPT</Button></form></CardContent></Card>;
  // The settings heading and its 个人订阅 tab name this page.
  return <div className="view-stack">
    {!connected && connect}
    {connected && <p className="caption" data-plan-allowance="unavailable">只统计经 Relay 的请求。上游未提供订阅的剩余额度。</p>}
    {[...model.connections].sort((a,b)=>Number(b.status==="reauth_required")-Number(a.status==="reauth_required")).map(connection => {
      const endpoint = "/me/credentials/" + encodeURIComponent(connection.id);
      const disconnected = connection.status === "disconnected";
      // One row per key: the live ones, then ended keys that still have recorded usage.
      const recorded = new Map(connection.usage.map(row => [row.keyId, row]));
      const live = new Set(connection.activeKeys.map(key => key.id));
      const rows = [...connection.activeKeys.map(key => ({id: key.id, name: key.name, prefix: key.key_prefix, usage: recorded.get(key.id)})),
        ...connection.usage.filter(row => !live.has(row.keyId)).map(row => ({id: row.keyId, name: row.keyName, prefix: null, usage: row}))];
      const name = personalConnectionLabel(connection);
      const confirmation = {
        primary: `断开「${name}」？`,
        details: "Relay 会停止接受所列密钥的新请求。已开始的请求可能继续。你可以重新授权同一账号，或在 ChatGPT 设置中撤销授权。"
      };
      return <Card key={connection.id} id={connection.id} tabIndex={-1}>
        <CardHeader><CardTitle><h2>{name}</h2></CardTitle><StateWord {...STATUS[connection.status]} /></CardHeader>
        <CardContent>
          {connection.status==="active" &&
            <Button asChild variant="outline"><a href={memberLocationHref("keys", {client: "codex", connection: connection.id})+"#member-key-form"}>创建 Codex 密钥</a></Button>}
          {rows.length ? <Table aria-label="使用此连接的密钥">
            <TableHeader><TableRow><TableHead>密钥</TableHead><TableHead>已记录请求</TableHead><TableHead>已记录令牌</TableHead><TableHead>计量覆盖</TableHead></TableRow></TableHeader>
            <TableBody>{rows.map(({id, name, prefix, usage}) => <TableRow key={id}>
              <TableCell><a href={memberHref("keys", id)}>{name}</a>{prefix ? <> <code>{prefix}</code></> : <span className="caption"> · 已失效</span>}</TableCell>
              <TableCell>{usage ? formatNumber(usage.requests) : "—"}</TableCell>
              <TableCell data-usage-tokens={!usage ? "none" : usage.totalTokens === null ? "unavailable" : "recorded"}>{!usage ? "—" : usage.totalTokens === null ? "未取得" : formatNumber(usage.totalTokens)}</TableCell>
              <TableCell>{usage ? `${formatNumber(usage.measured)} / ${formatNumber(usage.requests)}` : "—"}</TableCell>
            </TableRow>)}</TableBody>
          </Table> : <p>没有关联的有效密钥。</p>}
          {disconnected ? <p role="status" data-connection-recovery="disconnected">
            Relay 已停止使用此连接。你可以重新授权同一账号，或在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」撤销授权。
            <a href="https://chatgpt.com/" rel="noreferrer"> 打开 ChatGPT</a>
          </p> : connection.status === "reauth_required" ? <p role="status" data-connection-recovery="reauth_required">
            登录信息变化或授权失效后，Relay 不会用此连接处理请求，所列密钥也不会改用组织连接。重新授权同一 ChatGPT 账号即可恢复；授权其他账号不会接管这些密钥。
          </p> : null}
          <div className="person-form-actions">
            <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant={connection.status === "reauth_required" ? "default" : "outline"}>重新授权</Button></form>
            {!disconnected ? <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
              <input type="hidden" name="confirm" value="1" />
              <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
              <Button type="submit" variant="danger">断开连接</Button>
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

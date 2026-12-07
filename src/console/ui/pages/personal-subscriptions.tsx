import type { readPersonalSubscriptions } from "../../../codex/personal-subscriptions";
import { formatNumber } from "../../format";
import { memberHref } from "../../member-href";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { ConfirmationFallback, confirmationAttributes } from "../fields";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

type Model = Awaited<ReturnType<typeof readPersonalSubscriptions>>;
const statusLabel = { active: "已连接", disconnected: "已断开", reauth_required: "需要重新授权" } as const;

export function PersonalSubscriptionsPage({ model }: { readonly model: Model }) {
  return <>
    <header className="page-head"><h1>我的订阅</h1><Button asChild variant="outline"><a href={memberHref("usage")}>查看用量</a></Button></header>
    <p className="lede">连接自己的 ChatGPT 订阅后，可在创建 Codex 密钥时选择它。个人连接不会成为组织默认连接。</p>
    {model.configured ?
      <form method="post" action="/me/subscriptions/connect"><Button type="submit">连接 ChatGPT</Button></form> :
      <p role="status">当前环境未开放 ChatGPT 订阅接入。</p>}
    <p className="caption">这里只统计经 Relay 的请求。ChatGPT 订阅剩余额度：上游未提供。</p>
    {model.connections.map(connection => {
      const endpoint = "/me/subscriptions/" + encodeURIComponent(connection.id);
      const cleanupOpen = connection.upstreamCleanup === "pending" || connection.upstreamCleanup === "unconfirmed";
      const retryCleanup = connection.status === "disconnected" && connection.cleanupCanRetry;
      const confirmation = {
        primary: retryCleanup ? `重试撤销「${connection.label}」的 ChatGPT 授权？` : `断开「${connection.label}」？`,
        details: retryCleanup ? "Relay 仍拒绝这些密钥的新请求。" : "所列密钥后续不能再使用此连接，也不会切换到组织共享订阅。已开始的请求可能继续。重新授权同一账号可恢复。"
      };
      return <Card key={connection.id}>
        <CardHeader><CardTitle><h2>{connection.label}</h2></CardTitle><Badge data-tone={connection.status === "active" ? "ok" : undefined}>{statusLabel[connection.status]}</Badge></CardHeader>
        <CardContent>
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
          {cleanupOpen ? <p role="status" data-upstream-cleanup={connection.upstreamCleanup}>
            Relay 已拒绝此连接的新请求，尚未确认 ChatGPT 端撤权。{!retryCleanup ? <>可在 ChatGPT 的「设置 → 安全与登录 → 使用 ChatGPT 登录」管理此授权。</> : null}
          </p> : null}
          <div className="person-form-actions">
            {model.configured && !retryCleanup && connection.upstreamCleanup !== "pending" ? <form method="post" action={endpoint + "/reconnect"}><Button type="submit" variant="outline">重新授权</Button></form> : null}
            {(connection.status !== "disconnected" || retryCleanup) ? <form method="post" action={endpoint + "/disconnect"} {...confirmationAttributes(confirmation)}>
              <input type="hidden" name="confirm" value="1" />
              <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />
              <Button type="submit" variant="destructive" data-variant="destructive">{retryCleanup ? "重试撤权" : "断开连接"}</Button>
            </form> : null}
          </div>
        </CardContent>
      </Card>;
    })}
  </>;
}

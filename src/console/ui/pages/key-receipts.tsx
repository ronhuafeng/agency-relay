import type { AdmissionReceipt, readKeyReceipts } from "../../../usage/admission-receipts";
import { memberHref, memberReceiptsHref } from "../../member-href";
import { useMemberScope } from "../../member-scope";
import { isSafePublicId } from "../../return-target";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Label } from "../components/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";

function outcome(row: AdmissionReceipt): string {
  if (!row.terminal_confirmed) return "上游结果未知";
  if (row.upstream_status !== null && row.upstream_status >= 400) return `上游返回 HTTP ${row.upstream_status}`;
  if (row.status === "error") return "请求出错，上游最终结果未知";
  if (row.upstream_status !== null && row.upstream_status >= 200 && row.upstream_status < 300) return `上游已接受（HTTP ${row.upstream_status}）`;
  if (row.status === "ok") return "已记录请求结果";
  return "已记录终态，结果详情已不可用";
}

export function KeyReceiptsPage({ report, keyId, match }: {
  report: NonNullable<Awaited<ReturnType<typeof readKeyReceipts>>>;
  keyId: string;
  match: string;
}) {
  const scope = useMemberScope();
  const serviceId = scope.service?.id;
  const unconfirmed = report.rows.filter(row=>!row.terminal_confirmed).length;
  const recent = memberReceiptsHref(keyId, serviceId);
  const services: Record<string, string> = {
    "surface:codex:production": "Codex", "surface:grok:production": "Grok", "surface:xai:production": "xAI API"
  };
  const filter = <form method="post" action={`${scope.prefix}/keys/${encodeURIComponent(keyId)}/receipts`} autoComplete="off" className="receipt-search">
      <Label htmlFor="receipt-id">Codex 客户端请求编号</Label>
      <Input id="receipt-id" name="client_request_id" required minLength={36} maxLength={36} pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}" placeholder="UUID" />
      <Button type="submit" variant="outline">查找请求</Button>
      {match !== "recent" && <a href={recent}>清除筛选</a>}
    </form>;
  return <section className="panel key-receipts" aria-label="最近计次请求">
    <a className="action-link" href={memberHref("keys", keyId, serviceId)}>返回密钥详情</a>
    <h1>{report.keyLabel} · 最近计次请求</h1>
    <p className="caption">密钥公开前缀 <code>{report.keyPrefix}</code> · 近 7 天（UTC）</p>
    {report.includesCodex || match !== "recent" ? filter : <details><summary>按 Codex 客户端请求编号查找</summary>{filter}</details>}
    {unconfirmed>0 && <p className="note">本页有 {unconfirmed} 条请求没有终态记录。请先核对客户端任务，避免重复调用。</p>}
    <p className="caption">放行时间和所用额度按每次调用记录。同一 Codex 客户端编号可对应多个 Relay 记录编号。</p>
    {report.rows.length ? <Table className="receipt-table" aria-label="计次请求明细">
      <TableHeader><TableRow><TableHead>放行时间</TableHead><TableHead>服务</TableHead><TableHead>所用额度</TableHead><TableHead>结果</TableHead><TableHead>Relay 记录编号</TableHead></TableRow></TableHeader>
      <TableBody>{report.rows.map(row => <TableRow key={row.attempt_id} data-terminal-confirmed={Boolean(row.terminal_confirmed)}>
        <TableCell><span className="receipt-label" aria-hidden="true">放行时间</span><time dateTime={row.admitted_at}>{row.admitted_at.replace("T", " ").replace(/Z$/, " UTC")}</time></TableCell>
        <TableCell><span className="receipt-label" aria-hidden="true">服务</span>{services[row.surface_grant] ?? "其他服务"}</TableCell><TableCell><span className="receipt-label" aria-hidden="true">所用额度</span>{row.credit_charge}</TableCell>
        <TableCell><span className="receipt-label" aria-hidden="true">结果</span><Badge data-tone={row.terminal_confirmed && row.upstream_status !== null && row.upstream_status >= 400 ? "bad" : undefined}>{outcome(row)}</Badge></TableCell><TableCell><span className="receipt-label" aria-hidden="true">Relay 记录编号</span>{isSafePublicId(row.attempt_id) ? <Input aria-label="Relay 记录编号" readOnly value={row.attempt_id} /> : "—"}</TableCell>
      </TableRow>)}</TableBody>
    </Table> : <p data-empty="receipts">此范围内没有匹配记录。上游是否执行仍需核对。</p>}
    {report.next && <a href={memberReceiptsHref(keyId, serviceId, match, report.next)}>更早的记录</a>}
  </section>;
}

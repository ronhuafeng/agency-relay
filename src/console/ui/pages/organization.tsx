import type { ControlAuditRow } from "../../control-audit";
import { CREDIT_SURFACE_IDS } from "../../../auth/credits";
import { productLabel } from "../../client-setup";
import { DashLink, VisibleRowFilter } from "../chrome";
import { Button } from "../components/button";
import { ConfirmationFallback, confirmationAttributes, type Confirmation } from "../fields";
import { Label } from "../components/label";
import { InputGroup, InputGroupInput, InputGroupAddon } from "../components/input-group";
import { formatNumber, formatOperatorInstantOrDash, presentText } from "../../format";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Card, CardContent, CardFooter } from "../components/card";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../components/table";
import { adminHref } from "../href";
import { capabilitySourceLabel } from "../../../auth/credential-policy";

interface QuotaDefault {
  readonly surface_grant: string;
  readonly monthly_allowance: number;
  readonly shared_provider_authority?: string;
}


function surfaceTitle(surface: string): string {
  return productLabel(surface) ?? surface;
}

export function QuotasPage({ defaults, impact }: { readonly defaults: readonly QuotaDefault[]; readonly impact: readonly {surface_grant: string; inherited: number; overridden: number}[] | null }) {
  const warning: Confirmation = {
    primary: "保存组织默认额度？继承它的账号立即使用新上限。",
    details: "个人覆盖继续生效。调整上限会保留本月已用量。额度按 UTC 自然月重置。0 credits 只允许原本获准的零计次操作。"
  };
  return (
    <section className="organization-policy-workspace" aria-label="组织默认额度" data-view-role="credit-policy">
      <header className="organization-policy-heading">
        <h2>组织默认额度</h2>
        <DashLink className="action-link" href={adminHref("people")}>调整单个账号额度</DashLink>
      </header>
      {impact===null && <p role="alert" data-read-state="unavailable">账号额度来源暂时无法读取。</p>}
      <form className="organization-policy-form" data-approval-heading="本次保存的三项月额度" autoComplete="off" data-dashboard-draft="credit-defaults" method="post" action="/admin/ui/credit-defaults" {...confirmationAttributes(warning)}><Card className="organization-policy-board">
      <input type="hidden" name="confirm" value="1"/>
      <header className="organization-policy-scope"><span>每人每月</span><span>按 UTC 自然月重置</span><InfoPopover id="organization-quota-rules" label="额度规则" iconOnly><p>按服务统计启用账号。同一账号可使用多项服务。组织默认只影响继承它的账号，不是组织共用预算。修改上限不会清零已用量。</p><p>0 credits 仍允许不计额度的操作，不等于停用服务。</p></InfoPopover></header>
      <CardContent>
        {defaults.map((row) => {
          const surface = row.surface_grant.split(":")[1] ?? row.surface_grant;
          const affected=impact?.find(item=>item.surface_grant===row.surface_grant);
          const id = `organization-quota-${surface}`;
          return (
            <div className="organization-policy-row" key={row.surface_grant} data-quota-default={surface} data-quota-label={surfaceTitle(surface)}>
              <Label htmlFor={id}>{surfaceTitle(surface)}<span className="sr-only"> 每月额度</span></Label>
              <div className="organization-policy-impact" id={`${id}-impact`}>
                {affected && <strong data-inherited={affected.inherited} data-overridden={affected.overridden}>继承 {formatNumber(affected.inherited)} · 个人覆盖 {formatNumber(affected.overridden)}</strong>}
                {surface === "xai" ? <><span>访问权限按上游连接单独授予</span><InfoPopover id="organization-xai-authority" label="xAI API 额度的影响" iconOnly><p>在<a href={adminHref("people")}>成员与服务</a>中为指定账号授予连接权限。此处只调整每月额度。</p></InfoPopover></> : <span>同一账号的所有 {surfaceTitle(surface)} 密钥共用</span>}</div>
              <div className="organization-policy-value"><input type="hidden" name={`expected_${surface}`} value={row.monthly_allowance}/><InputGroup><InputGroupInput id={id} aria-describedby={`${id}-impact ${id}-current`} name={surface} defaultValue={row.monthly_allowance} type="number" min="0" step="1" required inputMode="numeric"/><InputGroupAddon align="inline-end">credits / 月</InputGroupAddon></InputGroup><span className="caption" id={`${id}-current`}>当前额度：{formatNumber(row.monthly_allowance)}</span></div>
            </div>
          );
        })}
      </CardContent><CardFooter><p className="caption">三项一起保存。继承账号使用新上限，个人覆盖继续生效，本月已用量保留。</p><ConfirmationFallback message={warning.primary} details={warning.details}/><Button type="submit" disabled={defaults.length !== CREDIT_SURFACE_IDS.length}>保存额度</Button></CardFooter>
      {defaults.length !== CREDIT_SURFACE_IDS.length ? <p role="alert">组织默认额度未完整读到，请重新读取后再保存。</p> : null}
      </Card></form>
    </section>
  );
}

export function ControlAuditPage({ rows, truncated = false, person }: { readonly rows: readonly ControlAuditRow[]; readonly truncated?: boolean; readonly person?: string | null }) {
  return (
    <section className="view-stack" aria-label="管理记录" data-view-role="control-audit">
      {person ? <div className="person-access-head"><div className="person-identity"><strong>账号 <code>{person}</code></strong>
        <p className="caption">显示最近 100 条直接以此账号为对象的管理操作。</p></div>
        <div className="person-access-head"><DashLink className="action-link" href={adminHref("people", {person})}>返回账号</DashLink>
          <DashLink className="action-link" href={adminHref("control-audit")}>查看组织记录</DashLink></div></div> : null}
      <header className="section-task">
        <h2>{person ? "此账号的管理操作" : "组织管理操作"}</h2>
        <DashLink href={adminHref("requests", {audit_user: person})}>查看服务请求</DashLink>
      </header>
      <VisibleRowFilter label="管理记录" placeholder="过滤当前管理记录" countLabel={`${formatNumber(rows.length)} 条`} rowCount={rows.length} shownRowsOnly action={truncated ? <Badge data-truncated="">最近 100 条 · 未显示全部记录</Badge> : undefined}>
        <div className="management-table"><Table scrollLabel="管理操作记录" aria-label="管理操作记录"><TableHeader><TableRow><TableHead>操作与对象</TableHead><TableHead>操作人</TableHead><TableHead>时间 (UTC)</TableHead><TableHead>结果</TableHead><TableHead className="table-header-help"><span className="sr-only">详情</span><InfoPopover id="management-history-scope" label="记录范围" iconOnly><p>按时间倒序显示最近 100 条管理操作。对象使用当前名称，操作人保留当时的邮箱。</p><p>请求结果请查看请求记录。</p></InfoPopover></TableHead></TableRow></TableHeader><TableBody>
          {rows.length === 0
            ? <TableRow><TableCell colSpan={5} className="empty" data-empty="none">还没有管理操作记录。</TableCell></TableRow>
            : rows.map((row, index) => (
              <TableRow className="control-record" key={`${row.at}:${index}`} data-audit-action={row.action}>
                <TableCell className="control-record-object"><strong>{actionLabel(row.action)}</strong>
                <div className="control-record-target">{row.target_href ? <DashLink className="action-link" href={row.target_href}>{presentText(recordTargetLabel(row))}</DashLink> : <span>{presentText(recordTargetLabel(row))}</span>}</div>
                {row.xai ? <><span className="record-subline">连接 {row.xai.currentLabel ?? "当前名称不可用"}</span><span className="record-subline" data-audit-grant-before={String(row.xai.before)} data-audit-grant-after={String(row.xai.after)} data-audit-revision={row.xai.revision ?? "unrecorded"}>{grantChange(row.xai)} · 版本 {row.xai.revision ?? "当时未记录"}</span></> : null}
                </TableCell><TableCell className="control-record-actor">{presentText(row.actor_email ?? "未记录邮箱")}<span>{row.actor_role === "admin" ? "管理员" : row.actor_role === "user" ? "成员" : "未记录角色"}</span></TableCell>
                <TableCell className="control-record-time"><time dateTime={row.at} title={row.at}>{formatOperatorInstantOrDash(row.at).replace(" UTC","")}</time></TableCell>
                <TableCell className="control-record-result" data-audit-result={row.result} data-audit-cleanup={row.cleanup === undefined ? undefined : row.cleanup ?? "unrecorded"}><ResultBadge row={row} /></TableCell>
                <TableCell className="control-record-detail"><InfoPopover id={`control-record-${index}`} label="操作详情" iconOnly><dl className="admin-facts"><div><dt>对象标识</dt><dd>{presentText(row.target_id || "不显示")}</dd></div><div><dt>对象类型</dt><dd>{targetTypeLabel(row)}</dd></div><div><dt>身份类型</dt><dd>{actorKindLabel(row.actor_kind)}</dd></div><div><dt>操作标识</dt><dd>{presentText(row.action)}</dd></div>
                  {row.xai ? <><div><dt>连接稳定标识</dt><dd>{row.xai.credentialId ?? "当时未记录"}</dd></div>
                    <div><dt>连接当前名称</dt><dd>{row.xai.currentLabel ?? (row.xai.credentialId ? "当前名称不可用" : "当时未记录")}</dd></div>
                    <div><dt>授权变化</dt><dd>{grantChange(row.xai)}</dd></div>
                    <div><dt>授权版本</dt><dd>{row.xai.revision ?? "当时未记录"}</dd></div></> : null}
                  </dl></InfoPopover></TableCell>
              </TableRow>
            ))}
        </TableBody></Table></div>
      </VisibleRowFilter>
    </section>
  );
}

function grantChange(event: NonNullable<ControlAuditRow["xai"]>) {
  const after = event.before === true && event.after === false ? "已收回" : grantLabel(event.after);
  return `${grantLabel(event.before)} → ${after}`;
}

function grantLabel(granted: boolean | null): string {
  return granted === null ? "当时未记录" : granted ? "已授权" : "未授权";
}

function ResultBadge({ row }: { readonly row: ControlAuditRow }) {
  if (row.cleanup === "cleared") return <Badge className="tone-badge tone-ok">已清理</Badge>;
  if (row.cleanup === "failed") return <Badge className="tone-badge tone-warn">清理待处理</Badge>;
  const status = resultLabel(row.result);
  if (row.cleanup === null) return <><Badge className={`tone-badge tone-${status.tone}`}>{status.label}</Badge><span className="record-subline">清理结果当时未记录</span></>;
  return <Badge className={`tone-badge tone-${status.tone}`}>{status.label}</Badge>;
}

function resultLabel(result: string): { readonly label: string; readonly tone: "ok" | "bad" | "neutral" } {
  if (result === "ok") return { label: "操作成功", tone: "ok" };
  if (result === "error") return { label: "操作失败", tone: "bad" };
  if (result === "denied") return { label: "操作被拒绝", tone: "bad" };
  return { label: "结果未知", tone: "neutral" };
}

function actorKindLabel(kind: string): string {
  if (kind === "access") return "控制台登录";
  if (kind === "admin_secret") return "管理接口";
  return "未记录身份";
}

function recordTargetLabel(row: ControlAuditRow): string {
  if (row.target_label) return row.target_label;
  if (row.target_type === "runtime_installation" && row.target_id) return `工具服务 · ${row.target_id}`;
  if (row.target_type === "surface_credit") {
    const surface = CREDIT_SURFACE_IDS.find(id => row.target_id === `surface:${id}`);
    if (surface) return `${surfaceTitle(surface)} 额度`;
  }
  return targetTypeLabel(row);
}

function targetTypeLabel(row: ControlAuditRow): string {
  const type = row.target_type;
  if (row.capability_source) return `${capabilitySourceLabel(row.capability_source)} 连接`;
  if (type === "runtime_installation") return "工具服务";
  if (type === "user") return "成员";
  if (type === "surface_credit") return "服务额度";
  if (type === "credential") return "上游连接设置";
  if (type === "api_key") return "密钥";
  if (type === "api_key_surface_credential") return "密钥的上游连接";
  if (type === "personal_codex_connection") return "个人 ChatGPT 连接";
  return "未记录对象";
}

function actionLabel(action: string): string {
  const labels: Readonly<Record<string, string>> = {
    "runtime.configure": "配置工具服务", "runtime.enable": "启用工具服务", "runtime.disable": "停用工具服务", "runtime.retire": "退役工具服务",
    "runtime.access.granted": "授予服务使用资格", "runtime.access.revoked": "撤回服务使用资格",
    "runtime.path": "更改服务地址", "runtime.rename": "更改工具服务名称", "runtime.tools": "更新工具选择",
    "runtime.credential.staged": "开始更新服务凭据", "runtime.credential.bound": "绑定服务凭据",
    "runtime.credential.aborted": "中止更新服务凭据", "runtime.cleanup.completed": "完成服务凭据清理",
    "service.create": "创建服务账号", "service.rename": "更改服务账号名称", "service.owner.change": "更改服务管理人",
    "user.create": "添加成员", "user.enable": "启用账号", "user.disable": "停用账号", "user.promote": "设为管理员", "user.demote": "设为成员", "user.email": "更改邮箱",
    "key.create": "创建密钥", "key.replace.create": "更换密钥", "key.rename": "更改密钥名称", "key.revoke": "撤销密钥", "key.revoke_all": "撤销全部密钥", "key.credential_binding.set": "更改密钥的上游连接",
    "xai_access.grant": "授予 xAI 连接访问权限", "xai_access.revoke": "收回 xAI 连接访问权限",
    "credit_policy.set": "设置个人额度", "credit_policy.delete": "恢复组织默认额度", "credit_default.set": "设置组织额度", "credential_default.set": "更改默认上游连接",
    "credential.retire": "开始退役", "credential.disconnect": "断开上游连接", "credential.force_disconnect": "强制断开上游连接", "credential.cleanup": "清理旧凭据", "credential.cleanup_retry": "重试清理旧凭据", "credential.migrate_bindings": "迁移密钥的上游连接", "credential.migrate_defaults": "迁移默认上游连接",
    "credential.chatgpt_pause": "暂停 ChatGPT 连接接收请求", "credential.chatgpt_resume": "恢复 ChatGPT 连接接收请求",
    "credential.chatgpt_daily_usage": "更新 ChatGPT 每日用量设置",
    "personal_codex.connect": "连接个人 ChatGPT", "personal_codex.reconnect": "重新授权个人 ChatGPT", "personal_codex.disconnect": "断开个人 ChatGPT",
    "credential.chatgpt_create": "添加 ChatGPT 连接", "credential.grok_create": "添加 Grok 连接", "credential.chatgpt_oauth_start": "开始连接 ChatGPT", "credential.chatgpt_oauth_complete": "完成连接 ChatGPT", "credential.grok_oauth_start": "开始连接 Grok", "credential.grok_oauth_complete": "完成连接 Grok",
    "credential.chatgpt_refresh": "刷新 ChatGPT 连接", "credential.grok_refresh": "刷新 Grok 连接", "credential.chatgpt_import": "导入 ChatGPT 连接", "credential.grok_import": "导入 Grok 连接", "credential.grok_test": "检查 Grok 连接", "credential.storage_purge": "清理连接数据"
  };
  return Object.hasOwn(labels, action) ? labels[action] ?? "管理操作" : "管理操作";
}

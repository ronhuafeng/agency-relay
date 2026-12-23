import type { DashboardMutationFlash } from "../dashboard-data";
import { buildClientSetupFiles, ENVIRONMENT_INSTALL, PRODUCT_ACCESS, productAccessLabels } from "../client-setup";
import { Button } from "./components/button";
import { DisclosureIsland } from "./islands";
import { Icon } from "./icon";
import { capabilitySourceLabel as sourceLabel, surfaceSource } from "../../auth/credential-policy";
import { accountHref, adminHref, credentialHref } from "./href";
import { creditPolicyText } from "../format";

type SetupResult = Extract<DashboardMutationFlash, {kind: "key_created" | "key_replacement_created"}>;
function SetupPackage({result}: {readonly result: SetupResult}) {
  const files = buildClientSetupFiles({token: result.token, scopes: result.grants});
  return <section className="sheet setup-package mutation-flash" data-mutation-flash={result.kind} data-one-time-key="true">
    <div className="panel-head"><h2>配置包已准备好</h2></div>
    <p className="panel-caption"><a className="text-link" data-dashboard-link="" href={result.kind === "key_replacement_created" && result.return_url ? result.return_url : adminHref("people", {person: result.user_id, key: result.key_id})}>{result.person} <Icon name="arrow" /></a></p>
    <p className="panel-caption">新密钥前缀：<code>{result.key_prefix}</code></p>
    <p className="panel-caption">这些文件包含新密钥。离开这个页面后不会再提供。</p>
    {result.kind === "key_replacement_created" ? <p className="panel-caption" data-replacement-overlap={result.old_key_remains_active ? "true" : "false"}>上一个密钥 {result.previous_key_url ? <a data-dashboard-link="" href={result.previous_key_url}><code>{result.previous_key_prefix}</code></a> : <code>{result.previous_key_prefix}</code>} {result.old_key_remains_active ? "在到期或撤销前仍然有效。确认新的安装可用后，再撤销旧密钥。" : "不会因为这次更换恢复有效。请单独验证新密钥的安装。"}</p> : null}
    {files.length ? <ul className="setup-downloads">{files.map((file) => <li key={file.client} data-client-setup={file.client}><div><strong>{file.clientLabel}</strong><p className="caption">{file.installTarget === null ? ENVIRONMENT_INSTALL : <>安装到 <code data-install-target>{file.installTarget}</code></>}</p></div>
      <Button asChild variant="outline"><a href={`data:text/plain;charset=utf-8,${encodeURIComponent(file.content)}`} download={file.filename}>下载 {file.filename}</a></Button></li>)}</ul> : <p className="empty">没有选择客户端。</p>}
    <DisclosureIsland control={{id: "one-time-secret", title: "手动复制密钥", token: result.token}} />
  </section>;
}
/** A result its page shows is confirmed briefly. Any other leaves something to do, so its notice stays. */
function shownByPage(flash: DashboardMutationFlash): boolean {
  switch (flash.kind) {
    case "runtime_changed": case "user_role": case "user_status": case "key_revoked": case "xai_access": case "credit_policy": case "credit_default":
    case "credential_binding": case "credential_default": case "credential_imported": case "credential_refreshed": case "credential_admission": return true;
    case "service_changed": return flash.action === "rename";
    case "credential_daily_usage": return !flash.inactive;
    case "credential_disconnected": case "credential_cleanup": return flash.token_cleanup === "cleared";
    default: return false;
  }
}
/** A refused value that its own field explains. */
function shownAtField(flash: DashboardMutationFlash): boolean {
  return flash.kind === "user_create_error" || flash.kind === "service_error" && flash.action !== "owner" || flash.kind === "user_lifecycle_error" && flash.action === "email";
}
/** `unread`: the page after the write could not be read, so this notice is the only evidence of the result. */
export function MutationNotice({flash, unread = false}: {readonly flash: DashboardMutationFlash | null | undefined; readonly unread?: boolean}) {
  const brief = flash && !unread && shownByPage(flash) ? "true" : undefined;
  if (flash?.kind === "catalog_changed" || flash?.kind === "catalog_error") return <section className="mutation-flash" role={flash.kind === "catalog_error" ? "alert" : "status"} data-mutation-flash={flash.kind}><p data-error-code={flash.kind === "catalog_error" ? flash.error_code : undefined}>{flash.message}</p></section>;
  if (flash?.kind === "runtime_changed") return <section className="mutation-flash" role="status" data-mutation-flash={flash.kind} data-brief-success={brief}><p>{flash.message}</p><a data-dashboard-link="" href={flash.return_url}>查看当前工具服务</a></section>;
  if (flash?.kind === "runtime_error") {
    // A changed revision needs the current page; any other rejection keeps the form and what was typed.
    const stale = flash.error_code === "runtime_changed";
    return <section className="mutation-flash" role="alert" data-mutation-flash={stale ? flash.kind : undefined} data-mutation-input-error={stale ? undefined : ""}><p data-error-code={flash.error_code}>{flash.message}</p><a data-dashboard-link="" data-rejected-read="" href={flash.return_url}>{stale ? "查看当前配置" : "查看当前工具服务"}</a></section>;
  }
  if (flash?.kind === "key_replacement_error") return <section className="mutation-flash" role="alert" data-mutation-input-error=""><h2>密钥没有更换</h2><p data-error-code={flash.error_code}>{flash.message}</p><p className="panel-caption">请修改到期时间后重新确认。原密钥和绑定没有更改。</p></section>;
  if (flash?.kind === "credential_task_error") {
    const href = flash.capability_source && flash.credential_id ? credentialHref(flash.capability_source, flash.credential_id, flash.section) : adminHref("credentials");
    return <section className="mutation-flash" role="alert" data-mutation-input-error=""><p data-error-code={flash.error_code}>{flash.message}</p>{flash.stale ? <a data-rejected-read="" href={href}>{flash.section === "usage" ? "查看每日用量" : flash.surface_grant && !flash.credential_id ? "查看默认连接" : "查看当前连接"}</a> : null}</section>;
  }
  if (flash?.kind === "credential_refresh_error") return <section className="panel mutation-flash" role="alert" data-mutation-flash={flash.kind}><p data-error-code={flash.error_code}>{flash.message}</p></section>;
  if (flash?.kind === "xai_access_error") return <p className="mutation-flash" role="alert" data-mutation-flash={flash.kind} data-error-code={flash.error_code}>{flash.message} <a href={accountHref(flash.user_id, "access")}>查看连接权限</a></p>;
  if (flash?.kind === "credit_default_error") return <section className="mutation-flash" role="alert" data-mutation-input-error=""><p data-error-code={flash.error_code}>{flash.message}</p><a data-rejected-read="" href={adminHref("people", {tab: "defaults"})}>查看当前组织额度</a></section>;
  if (!flash || flash.kind === "credential_oauth_started" || !unread && shownAtField(flash)) return null;
  if (flash.kind === "user_create_error" || flash.kind === "service_error" || flash.kind === "user_lifecycle_error") return <section className="panel mutation-flash" role="alert" data-mutation-input-error=""><p data-error-code={flash.error_code}>{flash.message}</p></section>;
  if (flash.kind === "key_created" || flash.kind === "key_replacement_created") return <SetupPackage result={flash} />;
  if (flash.kind === "credential_binding") return <section className="panel mutation-flash" role="status" data-mutation-flash={flash.kind} data-brief-success={brief} data-surface-grant={flash.surface_grant}><div className="panel-head"><h2>{`${productAccessLabels([flash.surface_grant])[0] ?? "客户端"} 上游绑定已更新`}</h2></div></section>;
  if (flash.kind === "user_created") return <section className="panel mutation-flash" role="status" data-mutation-flash={flash.kind}><div className="panel-head"><h2>{`已添加 ${flash.email}。`}</h2></div><p className="panel-caption">已建立普通成员身份，尚未生成密钥。成员可使用这个组织邮箱登录，再按当前额度与服务条件管理自己的密钥。</p></section>;
  if (flash.kind === "credit_default") return (
    <section className="panel mutation-flash" role="status" data-mutation-flash={flash.kind} data-brief-success={brief}>
      <div className="panel-head"><h2>组织额度已更新</h2></div>
      <p className="panel-caption">{flash.defaults.map(row=>`${productAccessLabels([row.surface_grant])[0] ?? row.surface_grant} · 每月 ${row.monthly_allowance} credits`).join("；")}</p>
      <p className="panel-caption"><a className="action-link" data-dashboard-link="" data-quota-confirmed-read="" href={adminHref("people", {tab: "defaults"})}>查看当前组织额度</a></p>
      <noscript><p className="panel-caption" data-quota-read-guidance="">若刷新时提示再次提交，请取消，改用上方链接。</p></noscript>
    </section>
  );
  let title: string; let detail: string | null = null;
  switch (flash.kind) {
    case "credential_default": title = `${productAccessLabels([flash.surface_grant])[0]} 默认连接已更新`; break;
    case "credential_migrated": title = flash.bindings + flash.defaults > 0 ? "所选项目已迁移" : "旧连接已进入退役阶段"; detail = `${flash.bindings} 项密钥绑定、${flash.defaults} 项默认连接已迁移。${flash.bindings + flash.defaults === 0 ? "本次没有移动绑定或默认连接。" : ""}旧连接正在退役。请核对剩余项目后，单独断开旧连接。服务商持有的文件、响应、任务和历史没有迁移。`; break;
    case "credential_disconnected": title = flash.token_cleanup === "failed" ? "连接已断开，旧凭据清理未确认" : "连接已断开，旧凭据已清理"; detail = flash.token_cleanup === "failed" ? "旧连接不能用于新绑定。请使用此连接的“重试清理”继续处理。" : null; break;
    case "credential_cleanup": title = flash.token_cleanup === "failed" ? "旧凭据清理仍未确认" : "旧凭据已清理"; detail = flash.token_cleanup === "failed" ? "连接没有恢复。请核对当前状态后重试清理。" : null; break;
    case "service_owner_changed": return <section className="panel mutation-flash" role="status" data-mutation-flash={flash.kind}>
      <div className="panel-head"><h2>服务管理人已更新</h2></div>
      <p className="panel-caption">密钥没有更改，之前保存的密钥仍可调用 API。需要更换时，先确认新密钥可用，再撤销旧密钥。</p>
      <a className="action-link" data-dashboard-link="" href={accountHref(flash.user_id, "keys")}>管理服务密钥</a>
    </section>;
    case "service_changed": title = flash.action === "create" ? "服务账号已创建" : `服务名称已更新为 ${flash.display_name}`; detail = flash.action === "create" ? `${flash.display_name}。三个服务的额度都是停用，先设置额度再创建密钥。` : null; break;
    case "key_revoked": title = `密钥 ${flash.key_prefix} ${flash.already_revoked ? "之前已经撤销" : "已撤销"}`; break;
    case "user_role": title = `角色已更新为${flash.role === "admin" ? "管理员" : "普通成员"}`; break;
    case "user_email": title = "邮箱已迁移"; detail = `${flash.previous_email} → ${flash.email}。旧控制台会话已失效，需使用新邮箱重新登录。密钥与历史不变；如有泄漏风险，请另外撤销或替换密钥。`; break;
    case "user_status": title = flash.status === "active" ? "账号已启用" : "账号已停用"; break;
    case "xai_access": return <p className="mutation-confirmation" role="status" data-mutation-flash="xai_access" data-brief-success={brief}>
      {flash.granted ? "已授予" : "已收回"}「{flash.label}」的 xAI 访问权限。 <a href={accountHref(flash.user_id, "access")}>查看当前权限</a>
    </p>;
    case "credit_policy": return <p className="mutation-confirmation" role="status" data-brief-success={brief} data-mutation-flash="credit_policy" data-credit-surface={flash.surface}>{PRODUCT_ACCESS[flash.surface].label} 额度已更新为{creditPolicyText(flash.mode, flash.monthly_allowance)}{flash.source === "organization" ? "（组织默认）" : ""}</p>;
    case "credential_created": title = `已添加 ${sourceLabel(flash.capability_source)} 连接`; break;
    case "credential_imported": title = `${sourceLabel(flash.capability_source)} 已连接`; break;
    case "credential_refreshed": title = `${sourceLabel(flash.capability_source)} 已刷新`; break;
    case "credential_daily_usage": title = "每日用量设置已保存"; detail = flash.inactive ? "每日上限未启用，启用后这个日期的上限才生效。" : null; break;
    case "credential_admission": title = flash.admission_state === "paused" ? "ChatGPT 连接已暂停接收请求" : "ChatGPT 连接已恢复接收请求"; break;
  }
  const credentialTask = flash.kind.startsWith("credential_") && !["credential_created", "credential_imported", "credential_refreshed", "credential_admission"].includes(flash.kind);
  const credentialKey = flash.kind === "credential_default" ? `${surfaceSource(flash.surface_grant)}:${flash.credential_id}`
    : "capability_source" in flash && "credential_id" in flash ? `${flash.capability_source}:${flash.credential_id}` : null;
  const readUrl = credentialTask ? adminHref("credentials", {credential: credentialKey, section: flash.kind === "credential_daily_usage" && credentialKey ? "usage" : null}) : null;
  return <section className="panel mutation-flash" role="status" data-mutation-flash={flash.kind} data-capability-source={"capability_source" in flash ? flash.capability_source : undefined} data-surface-grant={"surface_grant" in flash ? flash.surface_grant : undefined} data-service-action={flash.kind === "service_changed" ? flash.action : undefined} data-role={flash.kind === "user_role" ? flash.role : undefined} data-user-status={flash.kind === "user_status" ? flash.status : undefined}
    data-brief-success={brief} data-token-cleanup={"token_cleanup" in flash ? flash.token_cleanup : undefined}
    data-admission-state={flash.kind === "credential_admission" ? flash.admission_state : undefined}
    data-migrated-bindings={flash.kind === "credential_migrated" ? flash.bindings : undefined} data-migrated-defaults={flash.kind === "credential_migrated" ? flash.defaults : undefined}>
    <div className="panel-head"><h2>{title}</h2></div>{detail ? <p className="panel-caption">{detail}</p> : null}{readUrl ? <a className="action-link" data-dashboard-link="" data-task-link={flash.kind === "credential_daily_usage" ? "" : undefined} data-dashboard-refresh={flash.kind === "credential_daily_usage" ? "" : undefined} href={readUrl}>{flash.kind === "credential_daily_usage" ? "查看每日用量" : "查看当前连接"}</a> : null}</section>;
}

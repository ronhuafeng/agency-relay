import type { AdminDashboardPeopleModel } from "../dashboard-data";
import { parseApiKeyScopes } from "../../auth/authenticate";
import { keyIsExpired, keyStateLabel } from "../key-label";
import { keyLifecycle } from "../../auth/key-state";
import { productAccessLabels } from "../client-setup";
import { formatOperatorInstantOrDash, personLabel } from "../format";
import { credentialChoices, clientFromGrant, type Client } from "./access-options";
import { Button } from "./components/button";
import { ConfirmationFallback, KeyExpiryField, confirmationAttributes, type Confirmation } from "./fields";
import { SelectView } from "./forms";
import { inventoryUrl } from "./href";
import { TaskLink } from "./chrome";
import { Badge } from "./components/badge";
import { TaskClose } from "./task-workspace";
function KeyAccount({model, keyId, grant, client, editable}: {readonly model: AdminDashboardPeopleModel; readonly keyId: string; readonly grant: string; readonly client: Client; readonly editable: boolean}) {
  const binding = model.credentialBindings.find((binding) => binding.api_key_id === keyId && binding.surface_grant === grant);
  const credentialId = binding?.credential_id ?? ""; const credentials = credentialChoices(model, client);
  const label = productAccessLabels([grant])[0] ?? "客户端";
  if (client === "codex" && model.selectedKey?.personal_codex_bound === 1) return <div className="key-account-fact"><strong>{label}</strong><span>成员自行管理连接</span></div>;
  if (credentials === null) return <div className="key-account-fact" data-credential-read-state="unknown"><strong>{label}</strong><p role="alert">连接列表暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p></div>;
  if (!editable) return <div className="key-account-fact"><strong>{label}</strong><span>{credentials.find((credential) => credential.id === credentialId)?.label ?? (credentialId ? "连接不可用" : "未选择连接")}</span></div>;
  const selected = credentials.some((credential) => credential.id === credentialId) ? credentialId : "";
  const prefix = model.selectedKey?.key_prefix ?? keyId;
  const warning: Confirmation = {
    primary: `更改 ${prefix} 的 ${label} 上游连接？之后的请求立即改用所选连接。${client === "xai" ? "将使用所选连接的团队共享资源。" : ""}`,
    details: "密钥之后使用所选连接。已有资源和历史保留在原连接。"
  };
  return <form className="inline-form" method="post" action={`/admin/ui/keys/${encodeURIComponent(keyId)}/credential-bindings/${client}${model.selectedPersonId ? `?person=${encodeURIComponent(model.selectedPersonId)}` : ""}`} data-action="credential-binding-set" autoComplete="off" data-dashboard-draft="binding" {...confirmationAttributes(warning)} data-confirm-credential="">
    <input type="hidden" name="key_return" value={model.canonicalUrl} />
    <SelectView control={{id: `select-binding-${keyId}-${client}`, name: "credential_id", label: `${label} 上游连接`, required: true, value: selected, options: credentials.length === 0 ? [{value: "", label: "没有可用连接", disabled: true}] : [{value: "", label: "选择连接", disabled: selected.length > 0}, ...credentials.map((credential) => ({value: credential.id, label: `${credential.label} · ${credential.status}`, disabled: credential.disabled, state: credential.state}))]}} />
    <ConfirmationFallback message={warning.primary} details={warning.details} />
    <Button type="submit" variant="outline" disabled={!credentials.some(credential => !credential.disabled)}>使用这个连接</Button>
  </form>;
}
export function KeyDetail({model}: {readonly model: AdminDashboardPeopleModel}) {
  const key = model.selectedKey; const person = model.selectedUser;
  if (!key || !person) return <section className="workspace-section" data-key-missing=""><h2>没有这个密钥</h2><p className="caption">这个账号没有这个密钥。</p><TaskLink className="action-link" href={inventoryUrl(model.canonicalUrl, {key: null}, "keys")}>查看这个账号的密钥</TaskLink></section>;
  const expired = keyIsExpired(key, model.nowMs); const grants = parseApiKeyScopes(key.scopes); const warning: Confirmation = {primary: `撤销 ${key.key_prefix}？此密钥立即且永久失效。`, details: "已经开始的请求或外部任务不保证立即停止。"};
  const replacement: Confirmation = {primary: `更换 ${key.key_prefix}？这会创建一个新密钥。`, details: "原密钥不会自动撤销。请先保存新的安装文件，再验证客户端。"};
  return <section className="key-detail workspace-section" id="key-detail" tabIndex={-1} data-key-detail={key.id}><header className="key-detail-head"><div><span className="eyebrow">{personLabel(person)}</span><h2>{key.name??"未命名密钥"}</h2><code className="key-prefix">{key.key_prefix}</code></div><div className="task-head-actions"><Badge className="key-state" data-key-state={keyLifecycle(key, person?.status, model.nowMs).state} data-owner-active={String(keyLifecycle(key, person?.status, model.nowMs).owner_active)}>{keyStateLabel(key, person, model.nowMs)}</Badge><TaskClose href={inventoryUrl(model.canonicalUrl, {key: null}, "keys")} label="收起密钥详情"/></div></header>
    <dl className="key-facts"><div><dt>创建时间</dt><dd>{formatOperatorInstantOrDash(key.created_at)}</dd></div><div><dt>到期时间</dt><dd>{formatOperatorInstantOrDash(key.expires_at)}</dd></div><div><dt>最近使用</dt><dd>{key.last_used_at ? formatOperatorInstantOrDash(key.last_used_at) : "尚未使用"}</dd></div></dl>
    <section className="key-accounts" aria-label="使用的上游连接"><h3>使用的上游连接</h3>{key.status === "active" && !expired && grants.length ? <p className="caption">每项服务单独更改，只影响这个密钥之后的请求。</p> : null}{grants.map((grant) => {const client = clientFromGrant(grant); return client ? <KeyAccount key={grant} model={model} keyId={key.id} grant={grant} client={client} editable={key.status === "active" && !expired} /> : null;})}{grants.length === 0 ? <p className="empty">没有客户端访问。</p> : null}{grants.includes("surface:xai") ? <p className="caption">xAI API 可以操作组织共享的资源。</p> : null}</section>
    {key.status === "active" ? <section className="key-operations" aria-label="密钥操作">{key.personal_codex_bound === 1 ? <p className="caption">此密钥使用个人连接，由成员自行更换。</p> : person.status !== "active" ? <p className="caption" data-issuance-blocker="account-disabled">账号已停用，无法更换密钥。</p> : expired ? <TaskLink className="action-link" href={inventoryUrl(model.canonicalUrl, {key: null, task: "give-access"}, "give-access")}>创建密钥</TaskLink> : <div className="key-operation"><p className="caption">这会创建一个新密钥和客户端文件。更换不会自动撤销原密钥。</p><form className="inline-form" method="post" action={`/admin/ui/keys/${encodeURIComponent(key.id)}/replace`} data-action="replace-key" autoComplete="off" data-dashboard-draft="replacement" data-draft-scope="key" {...confirmationAttributes(replacement)}><ConfirmationFallback message={replacement.primary} details={replacement.details} /><input type="hidden" name="key_return" value={model.canonicalUrl} /><KeyExpiryField /><input type="hidden" name="confirm" value="1" /><Button type="submit">更换密钥</Button></form></div>}
      <div className="key-operation"><p className="caption">撤销后拒绝新的认证，无法恢复。</p><form className="inline-form" method="post" action={`/admin/ui/keys/${encodeURIComponent(key.id)}/revoke?person=${encodeURIComponent(person.id)}`} data-action="revoke-key" {...confirmationAttributes(warning)}><ConfirmationFallback message={warning.primary} details={warning.details} /><input type="hidden" name="key_return" value={model.canonicalUrl} /><input type="hidden" name="confirm" value="1" /><Button type="submit" variant="destructive">撤销密钥</Button></form></div>
    </section> : null}
  </section>;
}

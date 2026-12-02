import type { AdminDashboardAccessModel } from "../dashboard-data";
import { projectCodexIdentity, projectGrokIdentity } from "../auth-management";
import { AccessChoiceIsland } from "./islands";
import { SelectView } from "./forms";
import type { SurfaceCapabilitySurface } from "../../plans/capabilities";
import { isAdministrativeTerminal } from "../../auth/credential-policy";
import { profileForSurfaceGrant } from "../../plans/execution-plans";
export type Client = "codex" | "grok" | "xai";
export function clientFromGrant(grant: string): Client | null {
  return profileForSurfaceGrant(grant)?.id ?? null;
}
export function accountChoices(model: AdminDashboardAccessModel, client: Client) {
  const nowMs = Date.parse(model.dataAsOf);
  if (client === "codex") return model.codexAuths?.map(auth => ({
    id: auth.id, label: auth.label, status: `${projectCodexIdentity({auth, nowMs}).statusLabel}${auth.admission_state === "paused" ? " · 已暂停" : ""}`,
    disabled: auth.admission_state === "paused" || isAdministrativeTerminal(auth.status)
  })) ?? null;
  if (client === "xai" && model.xaiAccess === null) return null;
  const permitted = client === "xai" ? new Set(model.xaiAccess?.filter(row => row.granted).map(row => row.account_id)) : null;
  return model.subscriptionAccounts?.filter(account => account.capability_source === "grok" && account.environment === "production").map(account => {
    const hasPermission = permitted === null || permitted.has(account.id);
    return {id: account.id, label: account.label, status: hasPermission ? projectGrokIdentity({account, nowMs}).statusLabel : "未授权",
      disabled: !hasPermission || isAdministrativeTerminal(account.status)};
  }) ?? null;
}
export function ClientAccessOption({access, accounts, entitled, retryHref}: {readonly access: SurfaceCapabilitySurface; readonly accounts: ReturnType<typeof accountChoices>; readonly entitled: boolean; readonly retryHref: string}) {
  if (accounts === null) return <div className="access-option" data-credential-read-state="unknown"><strong>{access.label}</strong><p role="alert">连接列表暂时无法读取。<a href={retryHref}>重新读取</a></p></div>;
  const hasConnection = accounts.some(account => !account.disabled);
  const unavailable = !entitled || !hasConnection;
  const description = access.id === "xai" ? "可使用上游团队的共享资源" : "";
  return <div className="access-option"><AccessChoiceIsland choice={{id: access.id, disabled: unavailable, accessLevel: access.accessLevel, label: access.label, badge: access.accessLevel === "selected" ? "指定访问" : null, description}} />
    {!hasConnection ? <p className="caption">当前没有可选择的 {access.label} 上游连接。{access.id === "xai" ? <a href="#xai-access">查看连接权限</a> : null}</p> : null}
    {!entitled ? <p className="caption" data-issuance-blocker="quota">当前额度不允许为 {access.label} 签发密钥。<a href="#credits">查看额度</a></p> : null}
    {unavailable ? null : <SelectView control={{id: `select-access-${access.id}`, name: `${access.id}_credential_account_id`, label: `${access.label} 上游连接`, required: false, value: "", options: [{value: "", label: "选择连接", disabled: false}, ...accounts.map((account) => ({value: account.id, label: `${account.label} · ${account.status}`, disabled: account.disabled}))]}} />}
  </div>;
}

import type { AdminDashboardPeopleModel } from "../dashboard-data";
import { projectCredential } from "../auth-management";
import { AccessChoiceIsland } from "./islands";
import { SelectView } from "./forms";
import type { SurfaceCapabilitySurface } from "../capabilities";
import { isAdministrativeTerminal, surfaceSource } from "../../auth/credential-policy";
import { PRODUCT_ACCESS, type ProductAccessId } from "../client-setup";
import { profileForSurfaceGrant } from "../../plans/execution-plans";
export type Client = ProductAccessId;
export function clientFromGrant(grant: string): Client | null {
  return profileForSurfaceGrant(grant)?.id ?? null;
}
export function credentialChoices(model: AdminDashboardPeopleModel, client: Client) {
  const nowMs = Date.parse(model.dataAsOf);
  const source = surfaceSource(PRODUCT_ACCESS[client].grant);
  if (client === "xai" && model.xaiAccess === null) return null;
  const permitted = client === "xai" ? new Set(model.xaiAccess?.filter(row => row.granted).map(row => row.credential_id)) : null;
  return model.credentials?.filter(credential => credential.capability_source === source).map(credential => {
    const hasPermission = permitted === null || permitted.has(credential.id);
    const paused = source === "chatgpt" && credential.admission_state === "paused";
    const projection = projectCredential({credential, nowMs});
    return {id: credential.id, label: credential.label,
      state: hasPermission ? paused ? "paused" : projection.state : "not-permitted",
      status: hasPermission ? `${projection.statusLabel}${paused ? " · 已暂停" : ""}` : "未授权",
      disabled: !hasPermission || paused || isAdministrativeTerminal(credential.status)};
  }) ?? null;
}
export function ClientAccessOption({access, accounts, entitled, retryHref}: {readonly access: SurfaceCapabilitySurface; readonly accounts: ReturnType<typeof credentialChoices>; readonly entitled: boolean; readonly retryHref: string}) {
  if (accounts === null) return <div className="access-option" data-credential-read-state="unknown"><strong>{access.label}</strong><p role="alert">连接列表暂时无法读取。<a href={retryHref}>重新读取</a></p></div>;
  const hasConnection = accounts.some(account => !account.disabled);
  const unavailable = !entitled || !hasConnection;
  const description = access.id === "xai" ? "可使用上游团队的共享资源" : "";
  return <div className="access-option"><AccessChoiceIsland choice={{id: access.id, disabled: unavailable, accessLevel: access.accessLevel, label: access.label, badge: access.accessLevel === "selected" ? "指定访问" : null, description}} />
    {!hasConnection ? <p className="caption">当前没有可选择的 {access.label} 上游连接。{access.id === "xai" ? <a href="#xai-access">查看连接权限</a> : null}</p> : null}
    {!entitled ? <p className="caption" data-issuance-blocker="quota">当前额度不允许为 {access.label} 签发密钥。<a href="#credits">查看额度</a></p> : null}
    {unavailable ? null : <SelectView control={{id: `select-access-${access.id}`, name: `${access.id}_credential_id`, label: `${access.label} 上游连接`, required: false, value: "", options: [{value: "", label: "选择连接", disabled: false}, ...accounts.map((account) => ({value: account.id, label: `${account.label} · ${account.status}`, disabled: account.disabled, state: account.state}))]}} />}
  </div>;
}

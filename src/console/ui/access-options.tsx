import type { ConsolePeopleModel } from "../dashboard-data";
import { projectCredential } from "../auth-management";
import { AccessChoiceIsland } from "./islands";
import { SelectView } from "./forms";
import { isAdministrativeTerminal, surfaceSource } from "../../auth/credential-policy";
import { PRODUCT_ACCESS, type ProductAccessId } from "../client-setup";
export type Client = ProductAccessId;
export function credentialChoices(model: ConsolePeopleModel, client: Client) {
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
/** `accessHref` and `creditsHref`: the account's tabs that hold its xAI connection permissions and its allowance. */
export function ClientAccessOption({access, accounts, entitled, retryHref, accessHref, creditsHref}: {readonly access: typeof PRODUCT_ACCESS[Client]; readonly accounts: ReturnType<typeof credentialChoices>; readonly entitled: boolean; readonly retryHref: string; readonly accessHref: string; readonly creditsHref: string}) {
  if (accounts === null) return <div className="access-option" data-credential-read-state="unknown"><strong>{access.label}</strong><p role="alert">连接列表暂时无法读取。<a href={retryHref}>重新读取</a></p></div>;
  const hasConnection = accounts.some(account => !account.disabled);
  const unavailable = !entitled || !hasConnection;
  // xAI reaches the upstream team's shared resources, so it is granted only to selected members.
  const selected = access.id === "xai";
  return <div className="access-option"><AccessChoiceIsland choice={{id: access.id, disabled: unavailable, accessLevel: selected ? "selected" : "everyday", label: access.label, badge: selected ? "指定访问" : null, description: selected ? "可使用上游团队的共享资源" : ""}} />
    {entitled && !hasConnection ? <p className="caption">没有可选择的上游连接。{access.id === "xai" ? <a className="text-link" href={accessHref}>查看连接权限</a> : null}</p> : null}
    {!entitled ? <p className="caption" data-issuance-blocker="quota">额度不允许创建密钥。<a className="text-link" href={creditsHref}>查看额度</a></p> : null}
    {unavailable ? null : <SelectView control={{id: `select-access-${access.id}`, name: `${access.id}_credential_id`, label: `${access.label} 上游连接`, required: false, value: "", options: [{value: "", label: "选择连接", disabled: false}, ...accounts.map((account) => ({value: account.id, label: `${account.label} · ${account.status}`, disabled: account.disabled, state: account.state}))]}} />}
  </div>;
}

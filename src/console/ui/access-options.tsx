import type { ConsolePeopleModel } from "../dashboard-data";
import { humanStatusLabel, projectStoredState } from "../auth-management";
import type { CredentialCondition } from "../people-data";
import { AccessChoiceIsland } from "./islands";
import { SelectView } from "./forms";
import { isAdministrativeTerminal, surfaceSource } from "../../auth/credential-policy";
import { PRODUCT_ACCESS, type ProductAccessId } from "../client-setup";
export type Client = ProductAccessId;
/** A connection's state for one account's keys, in the words of its own page, and whether it serves them now. */
export function connectionCondition(credential: CredentialCondition, permitted: boolean, nowMs: number) {
  if (!permitted) return {state: "not-permitted", status: "未授权", serving: false};
  const stored = projectStoredState(credential.status, credential.expires_at, nowMs);
  const healthy = stored === "active" || stored === "expiring_soon" || stored === "retiring";
  const paused = credential.admission_state === "paused";
  return {state: paused ? "paused" : stored, serving: healthy && !paused,
    status: paused ? `${stored === "active" ? "" : `${humanStatusLabel(stored)} · `}已暂停接收请求` : humanStatusLabel(stored)};
}
export function credentialChoices(model: ConsolePeopleModel, client: Client) {
  const nowMs = Date.parse(model.dataAsOf);
  const source = surfaceSource(PRODUCT_ACCESS[client].grant);
  if (client === "xai" && model.xaiAccess === null) return null;
  const permitted = client === "xai" ? new Set(model.xaiAccess?.filter(row => row.granted).map(row => row.credential_id)) : null;
  return model.credentials?.filter(credential => credential.capability_source === source).map(credential => {
    const condition = connectionCondition(credential, permitted === null || permitted.has(credential.id), nowMs);
    return {id: credential.id, label: credential.label, ...condition,
      disabled: condition.state === "not-permitted" || condition.state === "paused" || isAdministrativeTerminal(credential.status)};
  }) ?? null;
}
/** `accessHref` and `creditsHref`: the account's tabs that hold its xAI connection permissions and its allowance. */
export function ClientAccessOption({access, accounts, entitled, retryHref, accessHref, creditsHref}: {readonly access: typeof PRODUCT_ACCESS[Client]; readonly accounts: ReturnType<typeof credentialChoices>; readonly entitled: boolean; readonly retryHref: string; readonly accessHref: string; readonly creditsHref: string}) {
  if (accounts === null) return <div className="access-option" data-credential-read-state="unknown"><strong>{access.label}</strong><p role="alert">连接列表暂时无法读取。<a href={retryHref}>重新读取</a></p></div>;
  const usable = accounts.filter(account => !account.disabled);
  const hasConnection = usable.length > 0;
  const unavailable = !entitled || !hasConnection;
  // xAI reaches the upstream team's shared resources, so it is granted only to selected members.
  const selected = access.id === "xai";
  return <div className="access-option"><AccessChoiceIsland choice={{id: access.id, disabled: unavailable, accessLevel: selected ? "selected" : "everyday", label: access.label, badge: selected ? "指定访问" : null, description: selected ? "可使用上游团队的共享资源" : ""}} />
    {entitled && !hasConnection ? <p className="caption">没有可选择的上游连接。{access.id === "xai" ? <a className="text-link" href={accessHref}>查看连接权限</a> : null}</p> : null}
    {!entitled ? <p className="caption" data-issuance-blocker="quota">额度不允许创建密钥。<a className="text-link" href={creditsHref}>查看额度</a></p> : null}
    {unavailable ? null : <SelectView control={{id: `select-access-${access.id}`, name: `${access.id}_credential_id`, label: `${access.label} 上游连接`, required: false, value: usable.length === 1 ? usable[0]!.id : "", options: [{value: "", label: "选择连接", disabled: false}, ...accounts.map((account) => ({value: account.id, label: `${account.label} · ${account.status}`, disabled: account.disabled, state: account.state}))]}} />}
  </div>;
}

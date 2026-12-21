import type { AdminDashboardPeopleModel } from "../dashboard-data";
import { keyIsExpired } from "../../auth/key-state";
import { PRODUCT_ACCESS, productAccessFromScopes, type ProductAccessId } from "../client-setup";
export function clientAccess(model: AdminDashboardPeopleModel, user: {id:string;status:string}) {
  const keys = model.accessKeys.filter(key=>key.user_id===user.id);
  const active = productAccessFromScopes(keys.filter(key=>!keyIsExpired(key,model.nowMs)).flatMap(key=>key.grants));
  const expired = productAccessFromScopes(keys.filter(key=>keyIsExpired(key,model.nowMs)).flatMap(key=>key.grants));
  return (Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).map(client=>({client,label:PRODUCT_ACCESS[client].label,state:active[client] ? user.status === "active" ? "granted" : "paused" : expired[client] ? "expired" : "none"} as const));
}

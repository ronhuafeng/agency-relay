import { verificationSurface, type MemberAccessModel, type MemberKeyFact, type MemberSurfaceFact } from "../member-access";
import { useMemberScope } from "../member-scope";
import { Button } from "./components/button";
import { Icon } from "./icon";

type Destination = "keys" | "setup" | "subscriptions" | "integrations" | "quota" | "usage" | "home";
interface Step {
  view: Destination;
  title: string;
  context: string;
  label: string;
  anchor?: string;
  keyId?: string;
}

// Use the same chronological ordering in the next action and each service.
// For equal timestamps, keep the failure visible until a later success.
export function latestRequest(keys: readonly MemberKeyFact[], surface?: MemberSurfaceFact["id"]) {
  type Observation = {at: string; ok: boolean; key: MemberKeyFact["key"]; plan: string};
  let latest: Observation | undefined;
  for (const {key,tasks} of keys) {
    if (!tasks.known) continue;
    for (const task of tasks.value) {
      const plan = task.route_profile_id;
      if (surface && verificationSurface(plan) !== surface) continue;
      const success = task.last_success_at;
      const failure = task.last_failure_at;
      if (success && (!latest || success > latest.at)) latest = {at:success,ok:true,key,plan};
      if (failure && (!latest || failure >= latest.at)) latest = {at:failure,ok:false,key,plan};
    }
  }
  return latest;
}

// One safe read per suggestion. Never infer a connection from a key or a
// completed task from a download. Each service retains its own actions below.
function nextStep(model: MemberAccessModel, hasTools: boolean, personal: boolean): Step {
  if (!model.keys.known) return {
    view:"home", title:"暂时无法查看密钥", context:"已有密钥状态未知。重新读取后再决定是否需要新建。", label:"重新查看"
  };
  const active = model.keys.value.filter(item=>item.key.lifecycle.state==="active");
  if (personal && active.some(item=>item.bindings.some(binding=>binding.state==="personal-reauth"))) return {
    view:"subscriptions", title:"个人连接需要重新授权", context:"先核对关联的 ChatGPT 订阅和受影响的密钥。", label:"查看订阅"
  };
  if (model.surfaces.some(s=>s.reason==="metadata-ready")) {
    const recent = latestRequest(active);
    if (recent && !recent.ok) {
      const {id, name, key_prefix} = recent.key;
      const duplicate = active.some(item=>item.key.id !== id && item.key.name === name);
      const identity = name && !duplicate ? name : `${name ?? "未命名密钥"} · ${key_prefix}`;
      return {
        view:"keys", keyId:id, title:"最近一条请求记录显示失败",
        context:`查看「${identity}」的请求结果，核对关联服务和权限。`, label:"查看这把密钥"
      };
    }
    if (!recent && active.some(item=>!item.tasks.known)) return {
      view:"home",title:"暂时无法查看请求结果",context:"已有密钥仍可管理，请稍后重新读取记录。",label:"重新查看"
    };
    return recent ? {
      view:"usage", title:"查看最近的服务活动", context:"按日期和模型核对请求次数、令牌用量和记录覆盖情况。", label:"查看用量"
    } : {
      view:"setup", title:"将密钥接入客户端", context:"用已保存的密钥在本机生成配置，发出请求后回到这里查看结果。", label:"配置客户端"
    };
  }
  if (model.canCreate && model.surfaces.some(s=>s.reason==="no-key" || s.reason==="expired")) return {
    view:"keys", anchor:"#member-key-form", title:active.length ? "为新服务创建密钥" : "创建密钥，接入首个服务",
    context:"选择需要的服务。新密钥只显示一次，请在离开前保存。", label:"前往创建"
  };
  if (active.length && model.surfaces.some(s=>s.reason==="binding-unavailable" || s.reason==="binding-unknown" || s.reason==="access-denied")) return {
    view:"keys",title:"核对密钥的服务权限",context:"查看每把密钥的绑定状态和可用操作。",label:"管理密钥"
  };
  if (personal && hasTools) return {
    view:"integrations",title:"接入已开放的工具",context:"工具使用资格独立于模型额度。选择一个工具查看接入方式。",label:"选择工具"
  };
  return {view:"quota",title:"查看服务额度",context:"逐项核对上限和重置日期。开通服务或调整额度需联系管理员。",label:"查看额度"};
}

export function MemberStart({model,hasTools}:{model:MemberAccessModel;hasTools:boolean}) {
  const {service,href}=useMemberScope();
  if(service?.status==="disabled") return null;
  const step=nextStep(model,hasTools,!service);
  return <section className="member-start" aria-label="下一步">
    <div><h2>{step.title}</h2><p>{step.context}</p></div>
    <Button asChild><a href={href(step.view,step.keyId)+(step.anchor??"")}>{step.label}<Icon name="arrow"/></a></Button>
  </section>;
}

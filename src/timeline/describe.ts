import type { Subject } from "../auth/changes";
import { profileForSurfaceGrant } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import { operationById } from "../catalog/catalog";
import { runtimeInstallations } from "../runtime/profiles";
import type { ChangeEntry } from "./timeline";
import { adminHref, credentialHref, runtimeAdminHref } from "../console/ui/href";
import { spaceMixed } from "../console/format";

/**
 * The words for a recorded change: one sentence naming what changed, and who did it. Labels are
 * read now, so a renamed object reads by its current name; an object that no longer exists reads
 * by a neutral word, never by its identifier.
 */

export type SubjectLabels = ReadonlyMap<string, string>;
/** Where an object's page is, for an administrator: its kind's page with it selected. */
export type SubjectLinks = ReadonlyMap<string, string>;
const key = (subject: Subject) => `${subject[0]}:${subject[1]}`;

const SERVICE_NAMES: Readonly<Record<string, string>> = { "surface:codex": "Codex", "surface:grok": "Grok", "surface:xai": "xAI" };
export function serviceName(surfaceGrant: unknown): string {
  return typeof surfaceGrant === "string" ? SERVICE_NAMES[surfaceGrant] ?? profileForSurfaceGrant(surfaceGrant)?.id ?? "服务" : "服务";
}

/** Current labels for every object the changes name, read in one statement per object type. */
export async function readSubjectLabels(env: Pick<Env, "DB" | "RUNTIME_MCP_ORIGIN" | "ADMIN_DASHBOARD_HOST">, subjects: readonly Subject[]): Promise<SubjectLabels> {
  return (await readSubjects(env, subjects)).labels;
}

export async function readSubjects(env: Pick<Env, "DB" | "RUNTIME_MCP_ORIGIN" | "ADMIN_DASHBOARD_HOST">, subjects: readonly Subject[]): Promise<{ labels: SubjectLabels; links: SubjectLinks }> {
  const ids = (type: Subject[0]) => JSON.stringify([...new Set(subjects.filter(s => s[0] === type).map(s => s[1]))]);
  const [users, keys, credentials] = await Promise.all([
    env.DB.prepare(`SELECT id, COALESCE(display_name, email, '') AS label FROM users WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("user")).all<{ id: string; label: string }>(),
    env.DB.prepare(`SELECT id, user_id, COALESCE(NULLIF(name, ''), key_prefix) AS label FROM api_keys WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("api_key")).all<{ id: string; user_id: string; label: string }>(),
    env.DB.prepare(`SELECT id, label, capability_source FROM credentials WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("credential")).all<{ id: string; label: string; capability_source: string }>()
  ]);
  const labels = new Map<string, string>();
  const links = new Map<string, string>();
  for (const row of users.results) {
    if (row.label) labels.set(`user:${row.id}`, row.label);
    links.set(`user:${row.id}`, adminHref("people", { person: row.id }));
  }
  for (const row of keys.results) {
    labels.set(`api_key:${row.id}`, row.label);
    links.set(`api_key:${row.id}`, adminHref("people", { person: row.user_id, key: row.id }));
  }
  for (const row of credentials.results) {
    labels.set(`credential:${row.id}`, row.label);
    links.set(`credential:${row.id}`, credentialHref(row.capability_source, row.id));
  }
  let tools: { id: string; label: string }[] = [];
  try { tools = runtimeInstallations(env as Env); } catch { /* an invalid declaration names no tool */ }
  for (const subject of subjects) {
    const [type, id] = subject;
    if (type === "tool") { const tool = tools.find(t => t.id === id); if (tool) { labels.set(key(subject), tool.label); links.set(key(subject), runtimeAdminHref(id)); } }
    if (type === "upstream" && Object.hasOwn(UPSTREAMS, id)) { labels.set(key(subject), UPSTREAMS[id as UpstreamId].label); links.set(key(subject), adminHref("catalog", { by: "source" })); }
    if (type === "operation") { const operation = operationById(id); if (operation) { labels.set(key(subject), operation.name); links.set(key(subject), adminHref("catalog", { op: id })); } }
    if (type === "policy") {
      const credit = id.startsWith("credit_default:");
      labels.set(key(subject), `${serviceName(id.slice(id.indexOf(":") + 1))} ${credit ? "组织默认额度" : "新密钥的默认连接"}`);
      links.set(key(subject), credit ? adminHref("people") : adminHref("credentials"));
    }
  }
  return { labels, links };
}

/** The first subject of a type the change names, with its label. */
function named(change: ChangeEntry, labels: SubjectLabels, type: Subject[0], fallback: string): string {
  const subject = change.subjects.find(s => s[0] === type);
  return subject ? labels.get(key(subject)) ?? fallback : fallback;
}

const possessive = (name: string) => `${name}的`;
const allowance = (value: unknown) => typeof value === "number" ? `每月 ${value}` : "不限";

/** One sentence for the change: the object first, then what happened to it. */
export function describeChange(change: ChangeEntry, labels: SubjectLabels): string {
  return spaceMixed(sentence(change, labels));
}

function sentence(change: ChangeEntry, labels: SubjectLabels): string {
  const user = () => named(change, labels, "user", "一个账号");
  const apiKey = () => `密钥「${named(change, labels, "api_key", "已删除的密钥")}」`;
  const credential = () => named(change, labels, "credential", "一条上游连接");
  const tool = () => named(change, labels, "tool", "工具服务");
  const upstream = () => named(change, labels, "upstream", "上游来源");
  const meta = change.meta;
  const service = serviceName(meta.surface_grant);
  const egress = (value: unknown) => value === "proxy" ? "代理" : value === "direct" ? "直连" : "默认";
  switch (change.action) {
    case "user.create": return `添加成员 ${user()}`;
    case "user.jit": return `${user()} 首次登录，自动加入组织`;
    case "user.enable": return `启用账号 ${user()}`;
    case "user.disable": return `停用账号 ${user()}`;
    case "user.promote": return `${user()} 设为管理员`;
    case "user.demote": return `${user()} 改为成员`;
    case "user.email": return `更改 ${user()} 的邮箱`;
    case "user.admin_protect": return `保护管理员 ${user()}`;
    case "user.admin_unprotect": return `取消保护管理员 ${user()}`;
    case "service.create": return `创建服务账号 ${user()}`;
    case "service.rename": return `服务账号改名为 ${user()}`;
    case "service.owner.change": return `更改服务账号 ${user()} 的管理人`;
    case "key.create": return `${possessive(user())}${apiKey()}已创建`;
    case "key.replace.create": return `${user()} 更换${apiKey()}`;
    case "key.rename": return `${apiKey()}改名`;
    case "key.revoke": return `撤销${apiKey()}`;
    case "key.revoke_all": return `撤销 ${user()} 的全部密钥`;
    case "key.credential_binding.set": return `${apiKey()}的 ${service} 改用 ${credential()}`;
    case "credit_policy.set": return `${possessive(user())} ${service} 额度改为${allowance(meta.monthly_allowance)}`;
    case "credit_policy.delete": return `${possessive(user())} ${service} 额度恢复组织默认`;
    case "credit_default.set": return `${service} 组织默认额度改为${allowance(meta.monthly_allowance)}`;
    case "credential_default.set": return `${service} 新密钥的默认连接改为 ${credential()}`;
    case "xai_access.grant": return `授予 ${user()} ${credential()} 的 xAI 连接权限`;
    case "xai_access.revoke": return `收回 ${user()} ${credential()} 的 xAI 连接权限`;
    case "credential.reauth_required": return `${credential()}转为需要重新连接`;
    case "credential.refresh_failed": return `${credential()}自动刷新失败`;
    case "credential.refresh_recovered": return `${credential()}自动刷新恢复`;
    case "credential.chatgpt_oauth_complete": case "credential.grok_oauth_complete": return `${credential()}完成授权`;
    case "credential.chatgpt_import": case "credential.grok_import": return `导入 ${credential()}`;
    case "credential.chatgpt_pause": case "credential.pause": case "credential.admission.pause": return `${credential()}暂停接收请求`;
    case "credential.chatgpt_resume": return `${credential()}恢复接收请求`;
    case "credential.chatgpt_daily_usage": return `更新 ${credential()} 的每日用量设置`;
    case "credential.retire": return `${credential()}开始退役`;
    case "credential.disconnect": return `断开 ${credential()}`;
    case "credential.force_disconnect": return `强制断开 ${credential()}`;
    case "credential.cleanup": return `清理 ${credential()} 的旧凭据`;
    case "credential.cleanup_retry": return `重试清理 ${credential()} 的旧凭据`;
    case "credential.migrate_bindings": return `把密钥从 ${credential()} 迁走`;
    case "credential.migrate_defaults": return `把默认连接从 ${credential()} 迁走`;
    case "personal_codex.connect": return `${user()} 连接个人 ChatGPT`;
    case "personal_codex.reconnect": return `${user()} 重新授权个人 ChatGPT`;
    case "personal_codex.disconnect": return `${user()} 断开个人 ChatGPT`;
    case "egress.set": return `${upstream()}的出口改为${egress(meta.selection)}`;
    case "egress.restore": return `${upstream()}的出口恢复默认（${egress(meta.effective)}）`;
    case "runtime.configure": return `配置 ${tool()}`;
    case "runtime.enable": return `启用 ${tool()}`;
    case "runtime.disable": return `停用 ${tool()}`;
    case "runtime.retire": return `退役 ${tool()}`;
    case "runtime.path": return `更改 ${tool()} 的地址`;
    case "runtime.rename": return `${tool()}改名`;
    case "runtime.tools": return `更新 ${tool()} 的工具选择`;
    case "runtime.credential.staged": return `${tool()}提交凭据写入`;
    case "runtime.credential.bound": return `${tool()}凭据写入完成`;
    case "runtime.credential.aborted": return `${tool()}放弃凭据写入`;
    case "runtime.cleanup.completed": return `${tool()}完成凭据清理`;
    case "runtime.access.granted": return `授予 ${user()} ${tool()} 的使用资格`;
    case "runtime.access.revoked": return `撤回 ${user()} ${tool()} 的使用资格`;
    default: return "管理操作";
  }
}

/** Who made the change, as the reader should see it. */
export function describeActor(change: Pick<ChangeEntry, "actor" | "action">, labels: SubjectLabels): string {
  const { actor } = change;
  if (actor.kind === "system") return change.action === "credential.refresh_failed" || change.action === "credential.reauth_required" ? "系统 · 自动刷新被上游拒绝" : "系统";
  if (actor.kind === "admin_secret") return "运维接口";
  const name = (actor.userId ? labels.get(`user:${actor.userId}`) : undefined) ?? actor.email ?? "已删除的账号";
  return actor.role === "admin" ? `${name}（管理员）` : name;
}

/** Whether a change happened to an object by itself rather than by a person. */
export const isSystemChange = (change: Pick<ChangeEntry, "actor">) => change.actor.kind === "system";

/** Every subject the changes name and every actor, for one label read. */
export function labelSubjects(changes: readonly ChangeEntry[]): Subject[] {
  return changes.flatMap(change => [...change.subjects, ...(change.actor.userId ? [["user", change.actor.userId] as Subject] : [])]);
}

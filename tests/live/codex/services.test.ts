import { randomUUID } from "node:crypto";
import { it } from "vitest";
import { HOST, call, env, isRecord } from "../support";
import { fetchLive, parseJson } from "../runtime";

// These examples are independent of the production route map. No mutation targets
// are selected from a member's inventory. Never print an upstream object or URL.
const base = "/backend-api";
const wham = base + "/wham";
const key = () => env("LIVE_PERSONAL_CHATGPT_TEST_KEY");
const safe = (s: unknown): s is string => typeof s === "string" && /^[\w~-][\w.~-]{0,199}$/.test(s);
const iso = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const dates = "?start_date=" + iso(7) + "&end_date=" + iso(1);
const daily = dates + "&group_by=day";
const workspace = daily + "&workspace_user=true";
const thread = randomUUID();
const turn = randomUUID();

async function query(path: string, data?: object) {
  const result = await call(HOST.codex + path, key(), {
    method: data ? "POST" : "GET", redirect: "manual",
    headers: { Accept: "application/json", ...(data ? { "Content-Type": "application/json" } : {}) },
    ...(data ? {body: JSON.stringify(data)} : {})
  });
  if (result.status < 200 || result.status >= 300) throw new Error("Service HTTP " + result.status);
  const value = parseJson(result.text);
  if (!isRecord(value) && !Array.isArray(value)) throw new Error("Expected service data");
  return value;
}

for (const path of [
  "/settings/user", "/config/bundle", "/workspace-messages", "/profiles/me", "/usage",
  "/rate-limit-reset-credits", "/usage/plan_limit_history?days=7", "/security-setup",
  "/usage/daily-token-usage-breakdown" + daily, "/usage/credit-usage-events",
  "/usage/daily-workspace-user-token-usage-breakdown" + daily,
  "/usage/daily-workspace-user-credit-usage" + dates + "&breakdown=model",
  "/analytics/daily-workspace-usage-counts" + workspace,
  "/analytics/daily-plugin-usage-metrics" + workspace + "&top_plugin_limit=5",
  "/analytics/daily-skill-usage-metrics" + workspace + "&top_skill_limit=5"
]) it("GET " + wham + path.split("?")[0], async () => { await query(wham + path); });

for (const path of [
  "/v1/organization-messages", "/v1/usage/me", "/v2/models?limit=5", base + "/codex/config/bundle",
  base + "/connectors/directory/list?external_logos=true", base + "/connectors/directory/list_workspace?external_logos=true",
  base + "/ps/plugins/suggested/codex?scope=GLOBAL&includeInstalled=false",
  base + "/ps/plugins/workspace/shared?limit=5", base + "/ps/plugins/workspace/created?limit=5",
  base + "/ps/plugins/search?q=docs&limit=5", base + "/ps/plugins/installed?limit=5",
  base + "/ps/plugins/signing-keys", base + "/plugins/featured?platform=codex"
]) it("GET " + path.split("?")[0], async () => { await query(path); });

for (const [path, body] of [
  [wham + "/usage/thread_usage/query_v2", { threads: [{thread_id: thread, descendant_thread_ids: []}] }],
  [wham + "/usage/thread_usage/query", { thread_ids: [thread] }],
  [wham + "/usage/thread-estimates/query", { threads: [{thread_id: thread, turn_ids: [turn]}], include_settled_response_ids: true }],
  ["/v1/analytics/codex/turn-costs", {turn_ids: [turn]}],
  [wham + "/statsig/bootstrap", {target_app: "PUBLIC-EVERYTHING-LEAKS-codex-cli", stable_id: randomUUID(),
    app_version: "0.1.0", locale: "en-US", system_name: process.platform, system_version: "1", window_type: "cli", brand_name: "codex"}]
] as const) it("POST " + path, async () => { await query(path, body); });

it("POST /backend-api/codex/memories/trace_summarize", async () => {
  const value = await query(base + "/codex/memories/trace_summarize", {
    model: process.env.LIVE_MEMORY_MODEL || "gpt-5.4-mini",
    traces: [{id: randomUUID(), metadata: {source_path: "example.json"}, items: [
      {type: "message", role: "user", content: [{type: "input_text", text: "Use pnpm for this sample project."}]}
    ]}]
  });
  if (!isRecord(value) || !Array.isArray(value.output)) throw new Error("Missing summary output");
});

async function listPlugins() {
  const page = await query(base + "/ps/plugins/list?scope=GLOBAL&limit=25");
  if (!isRecord(page) || !Array.isArray(page.plugins)) throw new Error("Missing plugins");
  return page.plugins.filter(isRecord);
}
let catalog: ReturnType<typeof listPlugins> | undefined;
const plugins = () => catalog ??= listPlugins();
it("GET /backend-api/ps/plugins/list", async () => { await plugins(); });
it("GET /backend-api/ps/plugins/{plugin_id}", async ctx => {
  const id = (await plugins()).find(p => safe(p.id))?.id;
  if (!safe(id)) return ctx.skip("No plugin");
  await query(base + "/ps/plugins/" + id);
});
it("GET /backend-api/ps/plugins/{plugin_id}/skills/{skill_name}", async ctx => {
  for (const plugin of await plugins()) {
    if (!safe(plugin.id) || !isRecord(plugin.release) || !Array.isArray(plugin.release.skills)) continue;
    const name = plugin.release.skills.find(s => safe(s?.name))?.name;
    if (safe(name)) {
      await query(base + "/ps/plugins/" + plugin.id + "/skills/" + name);
      return;
    }
  }
  ctx.skip("No catalog skill");
});
it("POST /backend-api/ps/apps/batch", async ctx => {
  const id = (await plugins()).flatMap(p => isRecord(p.release) && Array.isArray(p.release.app_ids) ? p.release.app_ids : []).find(safe);
  if (!id) return ctx.skip("No catalog app");
  await query(base + "/ps/apps/batch", {app_ids: [id], include_tools: false});
});

async function listSkills() {
  const page = await query(base + "/hazelnuts?scope=installed&include_plugin_skills=false&include_permissions=true");
  if (!isRecord(page) || !Array.isArray(page.hazelnuts)) throw new Error("Missing account skill list");
  return page.hazelnuts.filter(isRecord);
}
let inventory: ReturnType<typeof listSkills> | undefined;
const skills = () => inventory ??= listSkills();
it("GET /backend-api/hazelnuts", async () => { await skills(); });
it("POST /backend-api/hazelnuts/{skill_id}/files/download", async ctx => {
  const skill = (await skills()).find(s => safe(s.id) && isRecord(s.files) && Object.hasOwn(s.files, "SKILL.md")
    && isRecord(s.permissions) && s.permissions.can_read === true);
  if (!skill) return ctx.skip("No readable account skill");
  const file = await call(HOST.codex + base + "/hazelnuts/" + skill.id + "/files/download", key(), {
    method: "POST", redirect: "manual", headers: {"Content-Type":"application/json"}, body: JSON.stringify({path:"SKILL.md"})
  });
  if (file.status !== 200 || !file.bytes.length) throw new Error("Skill download HTTP " + file.status);
});

it("GET /backend-api/wham/remote/control/environments/{environment_id}/clients", async ctx => {
  const id = process.env.LIVE_REMOTE_ENVIRONMENT_ID;
  if (!safe(id)) return ctx.skip("No enrolled environment");
  await query(wham + "/remote/control/environments/" + id + "/clients?limit=5");
});

const mcpEndpoint = HOST.codex + base + "/ps/mcp";
async function negotiate() {
  const headers = new Headers({Accept: "application/json, text/event-stream", "Content-Type": "application/json"});
  const response = await call(mcpEndpoint, key(), {
    method: "POST", redirect: "manual", headers,
    body: JSON.stringify({jsonrpc:"2.0", id:1, method:"initialize",
      params:{protocolVersion:"2025-06-18", capabilities:{}, clientInfo:{name:"agency-relay", version:"1"}}})
  });
  const result = rpcResult(response, 1);
  if (typeof result.protocolVersion !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(result.protocolVersion)) {
    throw new Error("Missing MCP protocol version");
  }
  headers.set("MCP-Protocol-Version", result.protocolVersion);
  const session = response.headers.get("mcp-session-id");
  if (session) headers.set("Mcp-Session-Id", session);
  return headers;
}

function rpcResult(response: Awaited<ReturnType<typeof call>>, id: number) {
  if (response.status !== 200) throw new Error("MCP HTTP " + response.status);
  const data = response.text.split("\n").find(line => line.startsWith("data:"))?.slice(5) ?? response.text;
  const message = parseJson(data);
  if (!isRecord(message) || message.id !== id || !isRecord(message.result)) throw new Error("Invalid MCP result");
  return message.result;
}

async function startSession() {
  const headers = await negotiate();
  const ready = await call(mcpEndpoint, key(), {
    method:"POST", headers, redirect:"manual",
    body:JSON.stringify({jsonrpc:"2.0", method:"notifications/initialized"})
  });
  if (ready.status < 200 || ready.status >= 300) throw new Error("MCP ready HTTP " + ready.status);
  return headers;
}

it("MCP /backend-api/ps/mcp initialize", async () => { await negotiate(); });
it("MCP /backend-api/ps/mcp tools/list", async () => {
  const response = await call(mcpEndpoint, key(), {
    method:"POST", headers:await startSession(), redirect:"manual",
    body:JSON.stringify({jsonrpc:"2.0", id:2, method:"tools/list", params:{}})
  });
  if (!Array.isArray(rpcResult(response, 2).tools)) throw new Error("Missing MCP tool list");
});
it("MCP /backend-api/ps/mcp events", async () => {
  const headers = await startSession();
  headers.set("Authorization", "Bearer " + key());
  headers.set("Accept", "text/event-stream");
  const response = await fetchLive(mcpEndpoint, {headers,redirect:"manual",signal:AbortSignal.timeout(15000)});
  const reader = response.body?.getReader();
  try {
    if (response.status !== 200) throw new Error("MCP events HTTP " + response.status);
    if (!reader || !response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("Invalid event stream");
    let text = "";
    const decoder = new TextDecoder();
    while (text.length < 65536) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, {stream:true});
      const line = /^data: *(.+)\r?\n/m.exec(text)?.[1];
      if (line && isRecord(parseJson(line))) return;
    }
    throw new Error("No MCP event");
  } finally { await reader?.cancel().catch(() => {}); }
});

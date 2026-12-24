import { bytesToHex } from "../crypto";
import { HttpError } from "../errors";
import { asRecord, headerMediaType, isRecord } from "../records";
import { readBoundedText } from "../runtime/bounded-body";

import type { McpAccount, McpChoice, McpDocumentation, McpOperation, Check } from "./mcp-types";
type Send = (headers: Headers, body: string) => Promise<Response>;
const invalid = () => new HttpError(502, "Incomplete MCP response", "server_error", "mcp_invalid_response");
const reject = () => new HttpError(409, "Refresh MCP tools", "invalid_request_error", "mcp_changed");
const maxBytes = 12 * 1024 * 1024;

class RpcError extends Error {}

// Streamable HTTP can deliver notifications before the reply and keep the stream open after it.
// A single tools/list data line can exceed the Responses decoder's 1 MiB line limit.
async function reply(response: Response, id: number) {
  function parse(text: string) {
    const message: unknown = JSON.parse(text);
    if (!isRecord(message) || message.jsonrpc !== "2.0") throw invalid();
    if (message.id !== id) return null;
    if (isRecord(message.error)) throw new RpcError();
    if (!isRecord(message.result) || "error" in message) throw invalid();
    return message.result;
  }
  if (headerMediaType(response.headers.get("content-type")) !== "text/event-stream") {
    const result = parse(await readBoundedText(response, { maxBytes, timeoutMs: 45000, reject: invalid }));
    if (result) return result;
    throw invalid();
  }
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "",
    size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      size += value?.length ?? 0;
      if (size > maxBytes) throw invalid();
      pending += decoder.decode(value, { stream: !done });
      const events = pending.split(/\r?\n\r?\n/);
      pending = done ? "" : events.pop()!;
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("\n");
        const result = data.trim() && parse(data);
        if (result) return result;
      }
      if (done) throw invalid();
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

async function hash(values: unknown[]) {
  return bytesToHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(values)))),
  );
}

// Project documentation only. Account IDs also occur inside descriptions and schema enums.
function documentation(tool: Record<string, unknown>, meta: Record<string, unknown> | null): McpDocumentation {
  const app = asRecord(meta?._codex_apps);
  const fields = [
    "connector_name",
    "connector_description",
    "ui",
    "openai/ui",
    "openai/fileParams",
    "openai/toolInvocation/invoking",
    "openai/toolInvocation/invoked",
  ];
  const doc: McpDocumentation = {
    title: typeof tool.title === "string" ? tool.title : undefined,
    description: typeof tool.description === "string" ? tool.description : undefined,
    inputSchema: asRecord(tool.inputSchema) ?? undefined,
    outputSchema: asRecord(tool.outputSchema) ?? undefined,
    annotations: asRecord(tool.annotations) ?? undefined,
    icons: Array.isArray(tool.icons) ? tool.icons : undefined,
    execution: asRecord(tool.execution) ?? undefined,
    _meta: {
      ...Object.fromEntries(fields.filter((key) => meta?.[key] !== undefined).map((key) => [key, meta?.[key]])),
      _codex_apps: app
        ? {
            resource_uri: app.resource_uri,
            contains_mcp_source: app.contains_mcp_source,
            requires_explicit_link_id: app.requires_explicit_link_id,
          }
        : undefined,
    },
  };
  const links = [
    meta?.link_id,
    ...(Array.isArray(meta?.link_accounts) ? meta.link_accounts.map((a) => asRecord(a)?.link_id) : []),
  ].filter((v): v is string => typeof v === "string" && !!v.trim());
  if (!links.length) return doc;
  return JSON.parse(
    JSON.stringify(doc, (_, value) => {
      if (typeof value !== "string") return value;
      for (const [index, link] of links.entries()) value = value.replaceAll(link, "[关联账号 " + (index + 1) + "]");
      return value.includes("@") ? value.replace(/[\w.+-]{1,64}@[\w.-]+\.[a-z]+/gi, "[邮箱]") : value;
    }),
  );
}

async function discover(send: Send, choice: McpChoice) {
  const headers = new Headers({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "Accept-Encoding": "identity",
    "X-OpenAI-Product-Sku": "codex",
  });
  let next = 0;
  async function rpc(method: string, params: object) {
    const id = method === "notifications/initialized" ? undefined : ++next;
    const response = await send(new Headers(headers), JSON.stringify({ jsonrpc: "2.0", method, id, params }));
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw invalid();
    }
    const session = response.headers.get("mcp-session-id");
    if (session) headers.set("Mcp-Session-Id", session);
    if (!id) {
      void response.body?.cancel().catch(() => undefined);
      return {};
    }
    return reply(response, id);
  }
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "agency-relay", version: "1" },
  });
  if (typeof init.protocolVersion !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(init.protocolVersion)) throw invalid();
  headers.set("Mcp-Protocol-Version", init.protocolVersion);
  await rpc("notifications/initialized", {});
  const cursors = new Set<string>(),
    operations = new Map<string, McpOperation>(),
    names = new Map<string, McpOperation>();
  // Link IDs stay in this session. A browser can select only handles from this credential's fresh list.
  const targets = new Map<string, { tool: McpOperation; link?: string; record: McpOperation | McpAccount }>();
  let cursor: string | undefined;
  do {
    const result = await rpc("tools/list", { cursor });
    if (!Array.isArray(result.tools) || operations.size + result.tools.length > 5000) throw invalid();
    for (const tool of result.tools) {
      if (!isRecord(tool) || typeof tool.name !== "string" || !tool.name || tool.name.length > 512) throw invalid();
      const meta = asRecord(tool._meta),
        schema = asRecord(tool.inputSchema),
        hints = asRecord(tool.annotations);
      const connector =
        typeof meta?.connector_name === "string" && meta.connector_name
          ? meta.connector_name
          : tool.name.split(".")[0]!;
      const explicit = asRecord(meta?._codex_apps)?.requires_explicit_link_id === true;
      const group = await hash([
        choice.connection,
        choice.generation,
        meta?.connector_id ?? connector,
        explicit ? null : meta?.link_id,
      ]);
      const id = await hash([group, tool.name, schema, hints]);
      if (operations.has(id) && !explicit) continue;
      const previous = names.get(tool.name);
      if (previous && previous.id !== id) previous.ambiguous = true;
      const row: McpOperation = operations.get(id) ?? {
        id,
        group,
        connector,
        name: tool.name,
        documentation: documentation(tool, meta),
        parameters: Object.keys(asRecord(schema?.properties) ?? {}).filter((k) => k !== "link_id"),
        required: Array.isArray(schema?.required)
          ? schema.required.filter((v): v is string => typeof v === "string" && v !== "link_id")
          : [],
        readOnly: hints?.readOnlyHint === true,
        destructive: hints?.destructiveHint === true,
        ambiguous: !!previous,
      };
      if (explicit) {
        row.accounts ??= [];
        for (const account of Array.isArray(meta?.link_accounts) ? meta.link_accounts : []) {
          const link = asRecord(account)?.link_id;
          if (typeof link !== "string" || !link.trim()) continue;
          const handle = await hash([id, link]);
          if (targets.has(handle)) continue;
          const name = [account.profile_workspace_name, account.link_name, account.profile_name].find(
            (v) => typeof v === "string" && v.trim(),
          );
          const record = { id: handle, label: (name || connector) + " · " + (row.accounts.length + 1) };
          row.accounts.push(record);
          targets.set(handle, { tool: row, link, record });
        }
      } else targets.set(id, { tool: row, record: row });
      operations.set(id, row);
      names.set(tool.name, row);
    }
    const token = result.nextCursor;
    if (token != null && typeof token !== "string") throw invalid();
    cursor = token || undefined;
    if (cursor && (cursors.has(cursor) || cursors.size >= 15)) throw invalid();
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return { operations, rpc, targets };
}

export async function personalMcp(
  db: D1Database,
  owner: string,
  choice: McpChoice,
  body: Record<string, unknown>,
  send: Send,
  check: () => Promise<void>,
  now: () => Date,
) {
  const call = body.action === "mcp.call";
  if (
    call &&
    (typeof body.tool !== "string" ||
      !isRecord(body.arguments) ||
      Object.hasOwn(body.arguments, "link_id") ||
      body.execute !== true ||
      JSON.stringify(body.arguments).length > 32768)
  )
    throw reject();
  const { operations, rpc, targets } = await discover(send, choice).catch((error) => {
    if (error instanceof HttpError) throw error;
    throw invalid();
  });
  const scope = [choice.connection, owner, Number(choice.generation)];
  if (!call) {
    const latest = await db
      .prepare(
        `SELECT tool_hash,started,outcome FROM personal_mcp_checks
      WHERE credential_id=? AND owner_user_id=? AND generation=?`,
      )
      .bind(...scope)
      .all<Check & { tool_hash: string }>();
    for (const { tool_hash, started, outcome } of latest.results) {
      const row = targets.get(tool_hash)?.record;
      if (row) row.latest = { started, outcome };
    }
    await check();
    return { tools: [...operations.values()] };
  }
  const handle = String(body.tool);
  const target = targets.get(handle);
  const tool = target?.tool;
  if (!tool || tool.ambiguous || tool.required.some((k) => !Object.hasOwn(body.arguments as object, k))) throw reject();
  const started = now().toISOString();
  let outcome: Check["outcome"] = "unknown";
  try {
    const result = await rpc("tools/call", {
      name: tool.name,
      arguments: target?.link ? { ...(body.arguments as object), link_id: target.link } : body.arguments,
    });
    if (result.isError === true) outcome = "failed";
    else if (Array.isArray(result.content) && (result.isError === false || result.isError === undefined))
      outcome = "success";
  } catch (error) {
    if (error instanceof RpcError) outcome = "failed";
    else if (error instanceof HttpError && error.code !== "mcp_invalid_response") throw error;
  }
  await check();
  await db
    .prepare(
      `INSERT INTO personal_mcp_checks(credential_id,owner_user_id,generation,tool_hash,started,outcome)
    SELECT credential_id,owner_user_id,credential_generation,?,?,? FROM usable_personal_codex_connections
    WHERE credential_id=? AND owner_user_id=? AND credential_generation=?
    ON CONFLICT(credential_id,owner_user_id,generation,tool_hash) DO UPDATE SET started=excluded.started,outcome=excluded.outcome
    WHERE excluded.started > personal_mcp_checks.started`,
    )
    .bind(handle, started, outcome, ...scope)
    .run();
  return { id: handle, latest: { started, outcome } };
}

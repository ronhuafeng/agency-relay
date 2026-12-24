import { expect, it } from "vitest";
import { makeFixture, consoleCookie } from "./fixture";
import { seedCredential, seedKey, seedPersonalConnection, seedUser, setAllowance } from "../support/rows";
import { handleRequest } from "../../src/router";
import type { McpOperation } from "../../src/verification/mcp-types";

async function setup() {
  const f = makeFixture();
  setAllowance(f.db, 200);
  for (const id of ["alice", "bob"]) seedUser(f.db, { id, email: id + "@example.com" });
  for (const id of ["one", "two", "foreign", "team"]) {
    const owner = id === "foreign" ? "bob" : "alice";
    seedCredential(f.db, { id, kind: id === "team" ? "shared" : "personal", label: "label-" + id });
    if (id !== "team") seedPersonalConnection(f.db, { credential_id: id, owner_user_id: owner });
    seedKey(f.db, { id: "key-" + id, user_id: owner, bindings: { "surface:codex": id } });
  }
  Object.assign(f.tokenAuthority, {
    async getPersonalAccessToken() {
      return { ok: true, value: { access_token: "fixture-" + f.tokenAuthority.currentName.split("vault_")[1] } };
    },
  });
  const origin = "https://" + f.env.CONSOLE_HOST;
  const cookie = "__Host-agency-console=" + (await consoleCookie(f, "alice@example.com"));
  const post = (body: object = {}) =>
    handleRequest(
      new Request(origin + "/me/verification", {
        method: "POST",
        headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mcp.list", connection: "one", generation: "1", confirm: true, ...body }),
      }),
      f.env,
      f.ctx,
      f.deps,
    );
  const sent: string[] = [];
  let mode = "ok";
  const links: unknown[] = [];
  f.deps.fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    const { id, method, params } = (await new Response(init?.body).json()) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    sent.push(
      [
        new URL(String(url)).pathname,
        method,
        headers.get("authorization"),
        headers.get("mcp-session-id"),
        headers.get("mcp-protocol-version"),
        params.name,
      ].join("|"),
    );
    if (mode === "reconnect" && method === "initialize") {
      f.db.sqlite.exec("UPDATE personal_codex_connections SET credential_generation=2 WHERE credential_id='one'");
    }
    if (method === "initialize")
      return Response.json(
        { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } },
        { headers: { "Mcp-Session-Id": "session" } },
      );
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/call") links.push((params.arguments as Record<string, unknown>).link_id);
    const tool =
      mode === "links"
        ? {
            name: "custom.read",
            _meta: {
              connector_name: "Custom",
              _codex_apps: { requires_explicit_link_id: true },
              link_accounts: [
                { link_id: "private-link-a", link_name: "Work" },
                { link_id: "private-link-b", link_name: "Home" },
              ],
            },
            description: "Account private-link-a at work@example.org",
            inputSchema: {
              properties: { link_id: { enum: ["private-link-a", "private-link-b"] } },
              required: ["link_id"],
            },
          }
        : {
            name: "custom.read",
            title: "Read item",
            description: "Lookup an item",
            annotations: { readOnlyHint: true, openWorldHint: false },
            outputSchema: { $defs: { result: { type: "boolean" } }, properties: { ok: { $ref: "#/$defs/result" } } },
            _meta: {
              connector_id: "custom",
              connector_name: "Custom",
              link_id: "private-link",
              connector_description: "Custom app",
              "openai/fileParams": ["item"],
              private: "never-expose",
            },
            inputSchema: { properties: { item: { type: "string" } }, required: ["item"] },
          };
    const result =
      method === "tools/list"
        ? params.cursor
          ? {
              tools: [tool, { name: "sound.list_voices", _meta: { connector_name: "Sound" } }],
              nextCursor: mode === "cycle" ? "next" : undefined,
            }
          : { tools: [tool], nextCursor: "next" }
        : { content: [{ type: "text", text: "private-output" }], isError: mode === "error" };
    const data = JSON.stringify({
      jsonrpc: "2.0",
      id: mode === "malformed" && method === "tools/call" ? 0 : id,
      result,
    });
    return new Response(
      ': ping\n\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ' + data + "\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  return {
    post,
    sent,
    f,
    links,
    mode: (v: string) => {
      mode = v;
    },
    list: async (connection = "one") => {
      const response = await post({ connection });
      expect(response.status, sent.join(",")).toBe(200);
      const data = await response.text();
      expect(data).not.toContain("private-link");
      return (JSON.parse(data) as { tools: McpOperation[] }).tools;
    },
  };
}

it("projects schema and app documentation without account or session data", async () => {
  const { list, mode } = await setup();
  const [custom, sound] = await list();
  expect(custom?.documentation).toEqual({
    title: "Read item",
    description: "Lookup an item",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { properties: { item: { type: "string" } }, required: ["item"] },
    outputSchema: { $defs: { result: { type: "boolean" } }, properties: { ok: { $ref: "#/$defs/result" } } },
    _meta: { connector_name: "Custom", connector_description: "Custom app", "openai/fileParams": ["item"] },
  });
  expect(sound?.documentation).not.toHaveProperty("outputSchema");
  mode("links");
  const [linked] = await list();
  expect(linked?.documentation.description).toBe("Account [关联账号 1] at [邮箱]");
  expect(linked?.documentation._meta).not.toHaveProperty("link_accounts");
  expect(linked?.parameters).toEqual([]);
});

it("discovers native and installed tools across pages and verifies only an explicitly selected current tool", async () => {
  const { list, sent, post, mode, f } = await setup();
  const tools = await list();
  // Initialization, initialized notification, and two pages each admit one credit.
  expect(
    f.db.sqlite
      .prepare(
        "SELECT sum(credit_charge) AS credits FROM credit_admissions WHERE key_id='key-one' AND plan_id='codex.personal_mcp_post'",
      )
      .get(),
  ).toEqual({ credits: 4 });
  expect(tools.map((t) => t.name)).toEqual(["custom.read", "sound.list_voices"]);
  expect(sent.at(-1)).toBe("/backend-api/ps/mcp|tools/list|Bearer fixture-one|session|2025-06-18|");
  const call = { action: "mcp.call", tool: tools[0]!.id, arguments: { item: "private-input" }, execute: true };
  expect((await post({ ...call, execute: false })).status).toBe(409);
  expect((await post({ ...call, tool: "unknown" })).status).toBe(409);
  expect((await post({ ...call, connection: "two" })).status).toBe(409);
  expect((await post({ ...call, arguments: {} })).status).toBe(409);
  expect(sent.some((x) => x.includes("tools/call"))).toBe(false);
  const result = await post(call);
  expect(await result.json()).toEqual({ id: call.tool, latest: { outcome: "success", started: expect.any(String) } });
  expect(sent.at(-1)).toBe("/backend-api/ps/mcp|tools/call|Bearer fixture-one|session|2025-06-18|custom.read");
  expect((await list())[0]?.latest?.outcome).toBe("success");
  expect((await list("two"))[0]).not.toHaveProperty("latest");
  expect(sent.at(-1)).toContain("Bearer fixture-two|");
  expect(
    f.db.sqlite
      .prepare(
        "SELECT count(*) AS n FROM personal_mcp_checks WHERE credential_id='one' AND owner_user_id='alice' AND generation=1 AND outcome='success'",
      )
      .get(),
  ).toEqual({ n: 1 });
  mode("error");
  expect(await (await post(call)).json()).toMatchObject({ latest: { outcome: "failed" } });
  mode("malformed");
  expect(await (await post(call)).json()).toMatchObject({ latest: { outcome: "unknown" } });
  mode("cycle");
  expect((await post()).status).toBe(502);
});

it("rejects foreign, shared, superseded and revoked credentials before discovery", async () => {
  const { post, sent, f } = await setup();
  for (const scope of [
    { connection: "foreign" },
    { connection: "team" },
    { generation: "2" },
    { confirm: false },
    { egress: "direct" },
  ])
    expect((await post(scope)).status).toBe(403);
  f.db.sqlite.exec("UPDATE api_keys SET revoked_at='2025-01-01T00:00:00.000Z' WHERE id='key-one'");
  expect((await post()).status).toBe(403);
  expect(sent).toEqual([]);
});

it("stops a paginated discovery when the owner reauthorizes the same subscription", async () => {
  const { post, sent, mode } = await setup();
  mode("reconnect");
  expect((await post()).status).toBe(403);
  expect(sent.map((v) => v.split("|")[1])).toEqual(["initialize"]);
});

it("requires selection of an advertised account and scopes evidence to that link", async () => {
  const { post, list, links, mode } = await setup();
  mode("links");
  const [tool] = await list();
  expect(tool!.accounts?.map((a) => a.label)).toEqual(["Work · 1", "Home · 2"]);
  const call = { action: "mcp.call", tool: tool!.accounts![1]!.id, arguments: {}, execute: true };
  expect((await post({ ...call, tool: tool!.id })).status).toBe(409);
  expect((await post({ ...call, arguments: { link_id: "private-link-a" } })).status).toBe(409);
  expect((await post(call)).status).toBe(200);
  expect(links).toEqual(["private-link-b"]);
  const [updated] = await list();
  expect(updated!.accounts?.map((a) => a.latest?.outcome)).toEqual([undefined, "success"]);
});

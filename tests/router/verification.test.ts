import { it, expect, vi } from "vitest";
import {
  admin,
  makeFixture,
  seedDashboardAdmin,
  DASHBOARD_ADMIN_ID,
  createKey,
  importSharedCredential,
} from "./fixture";
import { attempt, classify, reserve } from "../../src/verification/attempt";
import { catalog } from "../../src/verification/catalog";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { egressFetch } from "../../src/egress/fetch";
import { policySnapshot } from "../../src/egress/settings";
import { createTestD1 } from "../support/sqlite-d1";

const scope = {
  actor: "admin",
  upstream: "chatgpt",
  operation: "L1",
  connection: "",
  generation: "",
  revision: "1",
  egress: "direct",
  colo: "MRS",
} as const;
const action = { action: "L1", upstream: "chatgpt", egress: "direct", confirm: true };
it("separates edge, application, content and malformed responses", async () => {
  for (const [response, outcome] of [
    [new Response(null, { status: 401 }), "reached"],
    [new Response(null, { status: 403 }), "edge"],
    [new Response("", { headers: { "cf-mitigated": "challenge" } }), "edge"],
  ] as const)
    expect(await classify(response, "L1")).toBe(outcome);
  for (const models of [[], [{}], [{ slug: " " }], null])
    expect(await classify(Response.json({ models }), "codex.models")).toBe("invalid");
  expect(await classify(Response.json({ models: [{ slug: "a" }] }), "codex.models")).toBe("success");
});
it("reserves once under contention and caps actor frequency", async () => {
  const { binding, sqlite } = createTestD1();
  try {
    const pair = await Promise.allSettled([reserve(binding, scope, 1), reserve(binding, scope, 1)]);
    expect(pair.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (let i = 1; i < 12; i++) {
      sqlite.exec("UPDATE verification_audit SET finished=1");
      await reserve(binding, scope, 2);
    }
    sqlite.exec("UPDATE verification_audit SET finished=2");
    await expect(reserve(binding, scope, 3)).rejects.toMatchObject({ status: 429 });
    await reserve(binding, scope, 61000);
  } finally {
    sqlite.close();
  }
});
it("does not turn a stalled provider into a success", async () => {
  const { binding, sqlite } = createTestD1();
  vi.useFakeTimers();
  try {
    const pending = attempt(
      binding,
      scope,
      "L1",
      () => new Date(),
      (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error()))),
    );
    await vi.advanceTimersByTimeAsync(8100);
    await pending;
    expect(sqlite.prepare("SELECT outcome FROM verification_audit").get()).toMatchObject({ outcome: "timeout" });
  } finally {
    vi.useRealTimers();
    sqlite.close();
  }
});
it("retains missing operations, isolates MCP and catches orphan plans", () => {
  const plans = listExecutionPlans();
  const items = catalog(new Map());
  expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  for (const p of plans) {
    const row = items.find((i) => i.id.split("#")[0] === p.id);
    expect(row?.route?.path, p.id).toBe(p.path);
    expect(row?.route?.reason || row?.route?.scenario, p.id).toBeTruthy();
    if (row?.route?.scenario) expect([p.method, p.creditCharge]).toEqual(["GET", 0]);
  }
  expect(items.filter((i) => i.id.includes("personal_mcp"))).toHaveLength(5);
  expect(catalog(new Map(), plans.slice(1)).find((i) => i.id === "codex.models")?.route).toBeNull();
  expect(items.find((i) => i.ref.includes("/api/pull"))?.route).toBeNull();
});
it("keeps a one-off direct request isolated from production traffic and never proxies websocket", async () => {
  const f = makeFixture();
  const sends: string[] = [];
  f.deps.fetch = async (url, init) => {
    sends.push(String(url));
    if (String(url).startsWith("https")) expect(new Headers(init?.headers).has("x-egress-secret")).toBe(false);
    return new Response();
  };
  const normal = egressFetch(f.env, f.deps.fetch);
  const once = egressFetch(f.env, normal, { once: { origin: "https://chatgpt.com", egress: "direct" } });
  const url = "https://chatgpt.com/a";
  await Promise.all([
    once(url, { headers: { "x-egress-secret": "discard" } }),
    normal(url),
    normal(url, { headers: { Upgrade: "websocket" } }),
  ]);
  expect(sends.sort()).toEqual(["http://egress-proxy.internal/a", url, url]);
});
it("audits manual selection and restoration with stale confirmation protection and bounded cache", async () => {
  const f = makeFixture();
  const url = "https://" + f.env.ADMIN_DASHBOARD_HOST + "/me/verification";
  const send = (body: object) => admin(f, url, { method: "POST", body: { ...action, ...body } });
  expect((await send({ transport: "websocket", egress: "proxy" })).status).toBe(403);
  expect((await send({ action: "switch", seq: 0 })).status).toBe(200);
  expect((await send({ action: "restore", seq: 0 })).status).toBe(409);
  expect((await send({ action: "restore", seq: 1 })).status).toBe(200);
  expect(f.db.sqlite.prepare("SELECT actor,previous,effective FROM egress_changes ORDER BY seq").all()).toEqual([
    { actor: DASHBOARD_ADMIN_ID, previous: "proxy", effective: "direct" },
    { actor: DASHBOARD_ADMIN_ID, previous: "direct", effective: "proxy" },
  ]);
  const clock = vi.spyOn(Date, "now").mockReturnValue(10);
  try {
    await policySnapshot(f.env.DB, true);
    f.db.sqlite.exec("UPDATE egress_changes SET selection='direct' WHERE seq=2");
    expect((await policySnapshot(f.env.DB)).get("https://chatgpt.com")?.selection).toBeNull();
    clock.mockReturnValue(15010);
    expect((await policySnapshot(f.env.DB)).get("https://chatgpt.com")?.selection).toBe("direct");
  } finally {
    clock.mockRestore();
  }
});
it("runs the authorized free plan and retains only scalar proof", async () => {
  const f = makeFixture();
  seedDashboardAdmin(f);
  await importSharedCredential(f);
  await createKey(f, DASHBOARD_ADMIN_ID, ["surface:codex"]);
  const url = "https://" + f.env.ADMIN_DASHBOARD_HOST + "/me/verification";
  const data = (await (await admin(f, url, { method: "GET" })).json()) as {
    choices: { generation: string; connection: string }[];
  };
  const { generation, connection } = data.choices[0]!;
  let calls = 0;
  f.deps.fetch = async () => {
    calls++;
    return Response.json({ models: [{ slug: "private-marker" }] });
  };
  const send = (operation: string, gen = generation) =>
    admin(f, url, { method: "POST", body: { ...action, action: "L2", operation, connection, generation: gen } });
  expect((await send("openai.live_multipart")).status).toBe(403);
  expect((await send("codex.models", "old")).status).toBe(403);
  expect((await send("codex.responses")).status).toBe(403);
  expect((await send("codex.models")).status).toBe(200);
  const row = f.db.sqlite.prepare("SELECT * FROM verification_audit").get();
  expect(row).toMatchObject({
    actor: DASHBOARD_ADMIN_ID,
    outcome: "success",
    connection,
    upstream: "chatgpt",
    egress: "direct",
    cost: 0,
  });
  expect(calls).toBe(1);
  expect(JSON.stringify(row)).not.toContain("private-marker");
  const read = async () =>
    (await (await admin(f, url, { method: "GET" })).json()) as {
      history: { operation: string }[];
      items: { id: string; route: null | { revision: string } }[];
    };
  const page = await read();
  expect(page.history.map((r) => r.operation)).toEqual(["L2"]);
  expect(JSON.stringify(page)).not.toContain("private-marker");
  for (const id of ["openai.live_multipart", "openai.realtime_multipart"]) {
    expect(page.items.find((i) => i.id === id)?.route).toBeNull();
  }
  const revision = page.items.find((i) => i.id === "codex.models")!.route!.revision;
  const verify = () =>
    admin(f, url, {
      method: "POST",
      body: {
        ...action,
        action: "verify",
        operation: "codex.models",
        generation,
        connection,
        revision,
        egress: "proxy",
      },
    });
  expect((await verify()).status).toBe(200);
  expect((await read()).history.map((r) => r.operation).sort()).toEqual(["L2", "codex.models"]);
  expect(
    f.db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM request_audit WHERE is_probe=1 AND egress IN ('direct','proxy')")
      .get(),
  ).toMatchObject({ n: 2 });
  f.db.sqlite.prepare("UPDATE api_keys SET revoked_at='2026-06-24T00:00:00.000Z' WHERE user_id=?").run(DASHBOARD_ADMIN_ID);
  expect((await read()).history).toHaveLength(0);
  expect((await verify()).status).toBe(403);
  expect(calls).toBe(2);
});

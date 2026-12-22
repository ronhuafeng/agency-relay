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
import { catalog, connectionTestPlan, unprobedReason } from "../../src/verification/catalog";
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
      sqlite.exec("UPDATE probes SET finished=1");
      await reserve(binding, scope, 2);
    }
    sqlite.exec("UPDATE probes SET finished=2");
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
    expect(sqlite.prepare("SELECT outcome FROM probes").get()).toMatchObject({ outcome: "timeout" });
  } finally {
    vi.useRealTimers();
    sqlite.close();
  }
});
it("gives every plan one test item with a reviewed disposition, and each service one connection test", () => {
  const plans = listExecutionPlans();
  const items = catalog(new Map());
  expect(items.map((i) => i.id)).toEqual(plans.map((p) => p.id));
  for (const p of plans) {
    const item = items.find((i) => i.id === p.id)!;
    // A disposition is a reviewed probe or a declared reason, never a fallback.
    expect(item.reason || item.scenario, p.id).toBeTruthy();
    if (item.scenario) expect([p.method, p.creditCharge, p.pattern ?? null], p.id).toEqual(["GET", 0, null]);
  }
  const catalogPlan = plans.find((p) => p.id === "grok.language_models")!;
  expect(unprobedReason(catalogPlan)).toBeTruthy();
  expect(unprobedReason({ ...catalogPlan, id: "grok.undeclared_catalog" })).toBeUndefined();
  // A connection test reads its service's free model list; a free voice list is a probe, not a connection test.
  expect(items.filter((i) => i.connectionTest).map((i) => i.id).sort()).toEqual(["codex.models", "grok.models", "xai.models"]);
  expect(items.find((i) => i.id === "codex.voices")).toMatchObject({ scenario: "voices", connectionTest: false });
  expect(["codex", "grok", "xai", "openai"].map((surface) => connectionTestPlan(surface)?.id)).toEqual(["codex.models", "grok.models", "xai.models", undefined]);
});
it("keeps a one-off direct request isolated from production traffic and never proxies websocket", async () => {
  const sends: string[] = [];
  const f = makeFixture({
    env: {
      EGRESS_PROXY: {
        fetch: async () => {
          sends.push("proxy");
          return new Response();
        },
      } as unknown as Fetcher,
    },
  });
  f.deps.fetch = async (url) => {
    sends.push("direct " + String(url));
    return new Response();
  };
  const normal = egressFetch(f.env, f.deps.fetch);
  const once = egressFetch(f.env, normal, { once: { origin: "https://chatgpt.com", egress: "direct" } });
  const url = "https://chatgpt.com/a";
  await Promise.all([once(url), normal(url), normal(url, { headers: { Upgrade: "websocket" } })]);
  expect(sends.sort()).toEqual(["direct " + url, "direct " + url, "proxy"]);
});
it("audits manual selection and restoration with stale confirmation protection and bounded cache", async () => {
  const f = makeFixture();
  const url = "https://" + f.env.ADMIN_DASHBOARD_HOST + "/me/verification";
  const send = (body: object) => admin(f, url, { method: "POST", body: { ...action, ...body } });
  expect((await send({ transport: "websocket", egress: "proxy" })).status).toBe(403);
  // A setting never introduces an origin: only an upstream in the table can be switched.
  for (const upstream of ["https://evil.example", "evil", "__proto__"])
    expect((await send({ action: "switch", upstream, seq: 0 })).status).toBe(403);
  expect(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes WHERE action LIKE 'egress.%'").get()).toEqual({ n: 0 });
  expect((await send({ action: "switch", seq: 0 })).status).toBe(200);
  expect((await send({ action: "restore", seq: 0 })).status).toBe(409);
  expect((await send({ action: "restore", seq: 1 })).status).toBe(200);
  expect(f.db.sqlite.prepare(`SELECT c.action, c.actor_user_id AS actor, json_extract(c.meta, '$.previous') AS previous,
    json_extract(c.meta, '$.effective') AS effective FROM control_changes c
    JOIN control_change_subjects s ON s.change_id = c.id AND s.subject_type = 'upstream' AND s.subject_id = 'chatgpt' ORDER BY c.rowid`).all()).toEqual([
    { action: "egress.set", actor: DASHBOARD_ADMIN_ID, previous: "proxy", effective: "direct" },
    { action: "egress.restore", actor: DASHBOARD_ADMIN_ID, previous: "direct", effective: "proxy" },
  ]);
  expect(f.db.sqlite.prepare("SELECT selection, seq FROM egress_selections WHERE upstream = 'chatgpt'").get()).toEqual({ selection: null, seq: 2 });
  const clock = vi.spyOn(Date, "now").mockReturnValue(10);
  try {
    await policySnapshot(f.env.DB, true);
    f.db.sqlite.exec("UPDATE egress_selections SET selection='direct' WHERE upstream='chatgpt'");
    expect((await policySnapshot(f.env.DB)).get("https://chatgpt.com")?.selection).toBeNull();
    // The snapshot belongs to the isolate, not to one binding object.
    let reads = 0;
    const sameDatabase = {
      prepare: (query: string) => {
        reads++;
        return f.env.DB.prepare(query);
      },
    } as unknown as D1Database;
    expect((await policySnapshot(sameDatabase)).get("https://chatgpt.com")?.selection).toBeNull();
    expect(reads).toBe(0);
    clock.mockReturnValue(15010);
    expect((await policySnapshot(sameDatabase)).get("https://chatgpt.com")?.selection).toBe("direct");
    expect(reads).toBe(1);
  } finally {
    clock.mockRestore();
  }
});
it("runs the authorized free plan and retains only scalar proof", async () => {
  const logged: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    }),
  );
  try {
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
  const row = f.db.sqlite.prepare("SELECT * FROM probes").get();
  expect(row).toMatchObject({
    actor: DASHBOARD_ADMIN_ID,
    outcome: "success",
    connection,
    upstream: "chatgpt",
    egress: "direct",
  });
  expect(calls).toBe(1);
  expect(JSON.stringify(row)).not.toContain("private-marker");
  const read = async () =>
    (await (await admin(f, url, { method: "GET" })).json()) as {
      choices: { connection: string }[];
      items: { id: string; revision: string }[];
    };
  const probed = () => f.db.sqlite.prepare("SELECT operation FROM probes ORDER BY operation").all().map((r) => r.operation);
  const page = await read();
  // The read carries only what a test needs to send: the operations and the bindings that admit one.
  expect(Object.keys(page).sort()).toEqual(["choices", "items"]);
  expect(probed()).toEqual(["L2"]);
  expect(JSON.stringify(page)).not.toContain("private-marker");
  // An interface without a plan is never a test item.
  for (const id of ["openai.live_multipart", "openai.realtime_multipart"]) {
    expect(page.items.find((i) => i.id === id)).toBeUndefined();
  }
  const revision = page.items.find((i) => i.id === "codex.models")!.revision;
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
  expect(probed()).toEqual(["L2", "codex.models"]);
  expect(
    f.db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM request_audit WHERE is_probe=1")
      .get(),
  ).toMatchObject({ n: 2 });
  f.db.sqlite.prepare("UPDATE api_keys SET revoked_at='2026-06-24T00:00:00.000Z' WHERE user_id=?").run(DASHBOARD_ADMIN_ID);
  expect((await read()).choices).toHaveLength(0);
  expect((await verify()).status).toBe(403);
  expect(calls).toBe(2);
  // A probe runs only free plans: it admits no credit and consumes none.
  expect(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_admissions").get()).toEqual({ n: 0 });
  expect(
    f.db.sqlite.prepare("SELECT COALESCE(SUM(consumed_credits),0) AS n FROM user_surface_credit_usage").get(),
  ).toEqual({ n: 0 });
  // Neither the connection's credential nor the response body is kept anywhere a reader can reach.
  const stored = JSON.stringify([
    f.db.sqlite.prepare("SELECT * FROM request_audit WHERE is_probe=1").all(),
    f.db.sqlite.prepare("SELECT * FROM probes").all(),
    f.db.sqlite.prepare("SELECT * FROM control_changes").all(),
    await read(),
  ]);
  const secret = f.tokenAuthority.savedToken!.access_token;
  expect(secret).toBeTruthy();
  expect(logged.length).toBeGreaterThan(0);
  for (const evidence of [stored, logged.join("\n")]) {
    expect(evidence).not.toContain("private-marker");
    expect(evidence).not.toContain(secret);
  }
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

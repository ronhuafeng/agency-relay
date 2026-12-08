import { createRequire } from "node:module";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { TokenAuthority } from "../../src/auth/token-authority";
import { handleRequest } from "../../src/router";
import { createKey, createUser, importSharedAuth, makeFixture } from "../router/fixture";

const { Miniflare, convertV4MiniflareOptions } = createRequire(import.meta.resolve("wrangler/package.json"))("miniflare");

let miniflare: InstanceType<typeof Miniflare>;
let namespace: DurableObjectNamespace<TokenAuthority>;

beforeAll(async () => {
  const compiled = await build({
    stdin: {
      contents: "export { TokenAuthority } from './src/auth/token-authority'; export default {};",
      resolveDir: process.cwd(), sourcefile: "codex-cooldown-runtime.ts"
    },
    bundle: true, write: false, format: "esm", platform: "node", external: ["cloudflare:workers"],
    logLevel: "silent"
  });
  miniflare = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: compiled.outputFiles[0]!.text,
    compatibilityDate: "2026-06-24", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { TOKEN_AUTHORITY: { className: "TokenAuthority", useSQLite: true } }
  }));
  namespace = await miniflare.getDurableObjectNamespace("TOKEN_AUTHORITY");
}, 20_000);

afterAll(async () => {
  await miniflare?.dispose();
});

it("shares an observed model cooldown across bound keys and preserves other traffic", async () => {
  const fixture = makeFixture();
  fixture.deps.now = () => new Date();
  const localAuthority = fixture.env.TOKEN_AUTHORITY;
  fixture.env.TOKEN_AUTHORITY = {
    idFromName: (name: string) => name,
    get: (name: string) => name.startsWith("codex-model-cooldown:")
      ? namespace.get(namespace.idFromName(name))
      : localAuthority.get(localAuthority.idFromName(name))
  } as unknown as Env["TOKEN_AUTHORITY"];

  const scope = "surface:codex:production";
  const firstUser = await createUser(fixture, "cooldown-first@example.com");
  const peerUser = await createUser(fixture, "cooldown-peer@example.com");
  const first = await createKey(fixture, firstUser.user.id, [scope]);
  const peer = await createKey(fixture, peerUser.user.id, [scope]);
  const alternate = await createKey(fixture, peerUser.user.id, [scope]);
  await importSharedAuth(fixture);
  const originalConnection = fixture.tokenAuthority.savedToken!.auth_id;
  const alternateConnection = "ac_other_test_connection";
  fixture.db.seedCodexAuth({
    ...fixture.db.codexAuths.get(originalConnection), id: alternateConnection, upstream_account_id: "alternate"
  });
  await fixture.env.DB.prepare("UPDATE api_key_surface_credentials SET codex_auth_id = ? WHERE api_key_id = ? AND surface_grant = ?")
    .bind(alternateConnection, alternate.key.id, scope).run();

  const send = (apiKey: string, model: string) => {
    const body = JSON.stringify({ model, input: "synthetic" });
    return handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body))
      },
      body
    }), fixture.env, fixture.ctx, fixture.deps);
  };
  const used = async (userId: string) => {
    const row = await fixture.env.DB.prepare("SELECT coalesce(sum(consumed_credits), 0) as credits FROM user_surface_credit_usage WHERE user_id = ? AND surface_grant = ?")
      .bind(userId, scope).first<{ credits: number }>();
    return row?.credits;
  };

  let dispatches = 0;
  const overload = 'event: error\ndata: {"type":"error","code":"server_is_overloaded","headers":{"Retry-After":"300"}}\n\n';
  const completed = 'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
  fixture.deps.fetch = async (_input, init) => {
    await new Response(init?.body).arrayBuffer();
    return new Response(++dispatches === 1 ? overload : completed, {
      headers: { "Content-Type": "text/event-stream" }
    });
  };

  const model = "gpt-6.2-sol";
  const failure = await send(first.api_key, model);
  expect(failure.status).toBe(200);
  await expect(failure.text()).resolves.toBe(overload);
  await fixture.ctx.flush();

  const denied = await send(peer.api_key, model);
  expect(denied.status).toBe(503);
  expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(Number(denied.headers.get("Retry-After"))).toBeLessThanOrEqual(300);
  await expect(denied.json()).resolves.toMatchObject({ error: { code: "codex_model_cooling_down" } });
  expect(dispatches).toBe(1);
  expect(await used(firstUser.user.id)).toBe(1);
  expect(await used(peerUser.user.id)).toBe(0);
  expect(fixture.db.audit.filter((row) => row.route_profile_id === "codex.responses")).toHaveLength(1);

  for (const [key, requestedModel] of [[peer.api_key, "gpt-6-luna"], [alternate.api_key, model]] as const) {
    const accepted = await send(key, requestedModel);
    expect(accepted.status).toBe(200);
    await expect(accepted.text()).resolves.toBe(completed);
  }
  await fixture.ctx.flush();
  expect(dispatches).toBe(3);
  expect(await used(peerUser.user.id)).toBe(2);

  const stored = namespace.get(namespace.idFromName(`codex-model-cooldown:${originalConnection}`));
  const recoveringModel = "gpt-6.1-sol";
  const expiry = Date.now() + 1500;
  const renewedModel = "gpt-6-terra";
  await stored.recordCodexModelOverload(recoveringModel, expiry);
  await stored.recordCodexModelOverload(renewedModel, expiry);
  await expect.poll(() => Date.now(), { timeout: 5000 }).toBeGreaterThanOrEqual(expiry);

  const contenders = await Promise.all([
    send(first.api_key, recoveringModel),
    send(peer.api_key, recoveringModel),
    send(first.api_key, recoveringModel),
    send(peer.api_key, recoveringModel)
  ]);
  expect(contenders.map((response) => response.status).sort()).toEqual([200, 503, 503, 503]);
  expect(dispatches).toBe(4);
  await Promise.all(contenders.map((response) => response.text()));
  await fixture.ctx.flush();

  const available = await send(peer.api_key, recoveringModel);
  expect(available.status).toBe(200);
  await expect(available.text()).resolves.toBe(completed);
  await fixture.ctx.flush();
  const availableState = await stored.claimCodexModelProbe(recoveringModel);
  expect(availableState).toEqual({ probeId: null, retryAt: null });

  const lease = await stored.claimCodexModelProbe(renewedModel);
  expect(lease.probeId).toBeTypeOf("string");
  const renewedDeadline = Date.now() + 60_000;
  await stored.recordCodexModelOverload(renewedModel, renewedDeadline);
  await stored.finishCodexModelProbe(renewedModel, lease.probeId!, true);
  expect(await stored.claimCodexModelProbe(renewedModel)).toEqual({ probeId: null, retryAt: renewedDeadline });
}, 20_000);

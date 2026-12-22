import { expect, it, vi } from "vitest";
import { handleRequest } from "../../src/router";
import { createKey, createUser, makeFixture, type Fixture } from "../router/fixture";

// A refusal before dispatch is counted for the key that was presented, once its secret matched.

const models = (f: Fixture, token: string) => handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
  headers: { Authorization: `Bearer ${token}` }
}), f.env, f.ctx, f.deps);
const denials = (f: Fixture) => f.db.sqlite.prepare(`SELECT day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at
  FROM admission_denials ORDER BY reason`).all();

it("counts a revoked key's refusals under its key and owner, and nothing for a key no one holds", async () => {
  const f = makeFixture();
  const { user } = await createUser(f, "denied@example.com");
  const key = await createKey(f, user.id, ["surface:codex"]);
  f.db.sqlite.prepare("UPDATE api_keys SET revoked_at = '2026-06-01T00:00:00.000Z' WHERE id = ?").run(key.key.id);

  for (let attempt = 0; attempt < 3; attempt++) expect((await models(f, key.api_key)).status).toBe(401);
  // Same prefix shape, wrong secret: never identified, so it has no owner to count against.
  expect((await models(f, key.api_key.slice(0, -4) + "xxxx")).status).toBe(401);
  await f.ctx.flush();

  expect(denials(f)).toEqual([{
    day: "2026-06-24", key_id: key.key.id, user_id: user.id, surface_grant: "surface:codex", credential_id: "",
    reason: "invalid_api_key", denials: 3, first_at: "2026-06-24T00:00:00.000Z", last_at: "2026-06-24T00:00:00.000Z"
  }]);
});

it("names the refusal by the code the client received and adds to an earlier window's count", async () => {
  const f = makeFixture();
  const { user } = await createUser(f, "scoped@example.com");
  const grokOnly = await createKey(f, user.id, ["surface:grok"]);

  const refused = await models(f, grokOnly.api_key);
  expect(refused.status).toBe(403);
  await expect(refused.json()).resolves.toMatchObject({ error: { code: "scope_denied" } });
  await f.ctx.flush();
  expect((await models(f, grokOnly.api_key)).status).toBe(403);
  await f.ctx.flush();

  expect(denials(f)).toMatchObject([{ key_id: grokOnly.key.id, surface_grant: "surface:codex", reason: "scope_denied", denials: 2 }]);
});

it("keeps the client's response when the count cannot be written", async () => {
  const f = makeFixture();
  const { user } = await createUser(f, "unwritten@example.com");
  const key = await createKey(f, user.id, ["surface:grok"]);
  f.db.sqlite.exec(`CREATE TRIGGER refuse_denials BEFORE INSERT ON admission_denials BEGIN SELECT RAISE(FAIL, 'unavailable'); END`);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const refused = await models(f, key.api_key);
    await f.ctx.flush();
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ error: { code: "scope_denied" } });
    expect(denials(f)).toEqual([]);
    expect(log).toHaveBeenCalledWith(JSON.stringify({ event: "admission_denials_write_failed", groups: 1 }));
  } finally {
    log.mockRestore();
  }
});

it("refuses route policy in the one local envelope and counts each refusal once under the code the client received", async () => {
  const f = makeFixture();
  const { user } = await createUser(f, "policy@example.com");
  const key = await createKey(f, user.id, ["surface:codex"]);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const send = (path: string, method: string) => handleRequest(new Request(`https://api.trustedtunnel.app${path}`, {
      method, headers: { Authorization: `Bearer ${key.api_key}` }
    }), f.env, f.ctx, f.deps);
    const cases = [
      ["/v1/models", "DELETE", 405, "method_not_allowed"],
      ["/v1/synthetic-unplanned", "GET", 404, "not_found"],
      ["/v1/models?api_key=synthetic", "GET", 400, "query_credential_not_allowed"]
    ] as const;
    for (const [path, method, status, code] of cases) {
      const response = await send(path, method);
      expect(response.status).toBe(status);
      const body = await response.json() as { error: Record<string, unknown> };
      expect(Object.keys(body.error).sort()).toEqual(["code", "message", "request_id", "type"]);
      expect(body.error).toMatchObject({ code, type: "invalid_request_error", request_id: response.headers.get("x-request-id") });
      expect(response.headers.get("Allow")).toBe(code === "method_not_allowed" ? "GET" : null);
    }
    await f.ctx.flush();
    expect(denials(f).map(row => [(row as { reason: string }).reason, (row as { denials: number }).denials]))
      .toEqual([["method_not_allowed", 1], ["not_found", 1], ["query_credential_not_allowed", 1]]);
  } finally {
    log.mockRestore();
  }
});

import { expect, it } from "vitest";
import { withCreditCleanup } from "../live/credit-cleanup";

// The operator's account readback once the run's service account is disabled.
const disabledAccount = (path: string) => path === "/admin/users/owned-user" ? { status: 200, json: { user: { id: "owned-user", status: "disabled" } } } : null;

it("attempts every owned cleanup and preserves the primary failure when revocation fails", async () => {
  const actions: string[] = [];
  const primary = new Error("primary assertion failed");
  let caught: unknown;
  try {
    await withCreditCleanup("owned-user", [
      { id: "first", token: "synthetic-first" },
      { id: "second", token: "synthetic-second" }
    ], async () => { throw primary; }, {
      admin: async (method, path) => {
        actions.push(`${method} ${path}`);
        if (path === "/admin/keys/first") throw new Error("private transport value");
        const account = disabledAccount(path); if (account) return account;
        return { status: 200, json: { states: [
          { surface_grant: "surface:codex", source: "organization" },
          { surface_grant: "surface:grok", source: "organization" }
        ] } };
      },
      call: async () => ({ status: 401, contentType: "application/json", text: '{"error":{"code":"invalid_api_key"}}' })
    });
  } catch (error) {
    caught = error;
  }
  expect(actions).toContain("DELETE /admin/keys/second");
  expect(actions).toContain("DELETE /admin/users/owned-user/credits/codex");
  expect(actions).toContain("DELETE /admin/users/owned-user/credits/grok");
  expect(actions).toContain("POST /admin/users/owned-user/status");
  expect(caught).toBeInstanceOf(AggregateError);
  expect((caught as AggregateError).errors).toContain(primary);
  expect(String(caught)).not.toContain("private transport value");
  expect((caught as AggregateError).errors.map(String).join("\n")).not.toContain("private transport value");
});

it("accepts verified revocation and inherited policy sources without removing retained usage", async () => {
  const keys: Array<{ id: string; token: string }> = [];
  const deleted: string[] = [];
  const disabled: unknown[] = [];
  let readback = false;
  await withCreditCleanup("owned-user", keys, async () => {
    keys.push({ id: "created-during-task", token: "synthetic-token" });
  }, {
    admin: async (method, path, body) => {
      if (method === "DELETE") deleted.push(path);
      if (method === "POST" && path === "/admin/users/owned-user/status") disabled.push(body);
      const account = disabledAccount(path); if (account) return account;
      if (method === "GET") readback = true;
      return { status: 200, json: { states: [
        { surface_grant: "surface:codex", source: "organization", consumed_credits: 1 },
        { surface_grant: "surface:grok", source: "organization", consumed_credits: 1 }
      ] } };
    },
    call: async (url, token, init) => {
      expect(url).toBe("https://api.trustedtunnel.app/backend-api/codex/responses");
      expect(token).toBe("synthetic-token");
      expect(init?.method ?? "GET").toBe("GET");
      return { status: 401, contentType: "application/json", text: '{"error":{"code":"invalid_api_key"}}' };
    }
  });
  expect(deleted).toEqual([
    "/admin/keys/created-during-task",
    "/admin/users/owned-user/credits/codex",
    "/admin/users/owned-user/credits/grok"
  ]);
  expect(readback).toBe(true);
  expect(disabled).toEqual([{ status: "disabled" }]);
});

it("rejects successful mutation responses when key or credit readback does not confirm cleanup", async () => {
  let caught: unknown;
  try {
    await withCreditCleanup("owned-user", [{ id: "owned-key", token: "synthetic-token" }], async () => {}, {
      admin: async (_method, path) => disabledAccount(path) ?? ({ status: 200, json: { states: [
        { surface_grant: "surface:codex", source: "organization" },
        { surface_grant: "surface:grok", source: "personal" }
      ] } }),
      call: async () => ({ status: 405, contentType: "application/json", text: '{"error":{"code":"method_not_allowed"}}' })
    });
  } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(AggregateError);
  expect((caught as AggregateError).errors.map((error: Error) => error.message)).toEqual([
    "owned credit key revocation readback failed",
    "owned credit policy readback failed"
  ]);
});

it("continues after a credit removal failure and reports missing policy readback safely", async () => {
  const deletes: string[] = [];
  let caught: unknown;
  try {
    await withCreditCleanup("owned-user", [], async () => {}, {
      admin: async (method, path) => {
        if (method === "DELETE") deletes.push(path);
        if (path.endsWith("/codex")) throw new Error("private upstream body");
        return disabledAccount(path) ?? { status: 200, json: { states: [] } };
      },
      call: async () => { throw new Error("no owned key expected"); }
    });
  } catch (error) { caught = error; }
  expect(deletes).toContain("/admin/users/owned-user/credits/grok");
  expect(caught).toBeInstanceOf(AggregateError);
  expect((caught as AggregateError).errors.map((error: Error) => error.message)).toEqual([
    "owned codex credit policy removal failed",
    "owned credit policy readback failed"
  ]);
});

it("fails when the run's service account is not confirmed disabled", async () => {
  let caught: unknown;
  try {
    await withCreditCleanup("owned-user", [], async () => {}, {
      admin: async (_method, path) => path === "/admin/users/owned-user"
        ? { status: 200, json: { user: { id: "owned-user", status: "active" } } }
        : { status: 200, json: { states: [
          { surface_grant: "surface:codex", source: "organization" },
          { surface_grant: "surface:grok", source: "organization" }
        ] } },
      call: async () => { throw new Error("no owned key expected"); }
    });
  } catch (error) { caught = error; }
  expect((caught as AggregateError).errors.map((error: Error) => error.message)).toEqual(["owned service account disable readback failed"]);
});

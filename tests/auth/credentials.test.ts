import { describe, expect, it, vi } from "vitest";
import { publicCredential } from "../../src/auth/credentials";
import { normalizeGrokImport } from "../../src/grok/session-import";
import { hmacSha256Hex, keyPrefix } from "../../src/crypto";
import { handleRequest } from "../../src/router";
import { seedCredential, seedKey, seedUser } from "../support/rows";
import { admin, makeFixture } from "../router/fixture";

const NOW = new Date("2026-07-28T00:00:00.000Z");

describe("Grok credential import and refresh classification", () => {
  it("normalizes Grok imports without requiring secrets in D1 metadata", () => {
    const grok = normalizeGrokImport({
      access_token: "xai",
      refresh_token: "xai-refresh",
      oidc_issuer: "https://auth.x.ai",
      oidc_client_id: "grok-build"
    }, NOW).token;
    expect(grok).toMatchObject({
      access_token: "xai",
      refresh_token: "xai-refresh",
      oidc_client_id: "grok-build"
    });
    expect(grok).not.toHaveProperty("oidc_issuer");
  });

  it("requires complete supported Grok OIDC refresh material", () => {
    expect(() => normalizeGrokImport({
      access_token: "xai",
      refresh_token: "xai-refresh"
    }, NOW)).toThrow(expect.objectContaining({
      code: "incomplete_grok_oidc_refresh_material"
    }));
    expect(() => normalizeGrokImport({
      access_token: "xai",
      refresh_token: "xai-refresh",
      oidc_issuer: "https://attacker.example",
      oidc_client_id: "grok-build"
    }, NOW)).toThrow(expect.objectContaining({
      code: "unsupported_grok_oidc_issuer"
    }));
    expect(normalizeGrokImport({ access_token: "access-only", upstream_account_id: "team-1" }, NOW)).toEqual({
      token: {
        access_token: "access-only",
        refresh_token: undefined,
        oidc_client_id: undefined,
        expires_at: undefined,
        upstream_account_id: "team-1",
        status: "active",
        last_refresh_at: NOW.toISOString()
      },
      import_source: "manual_fields",
      warnings: [],
      expires_at_defaulted: false
    });
  });

  it.each(["chatgpt", "grok"] as const)("publicCredential returns a %s credential without token material or private policy", source => {
    const publicRow = publicCredential({
      id: "credential_1",
      capability_source: source,
      kind: "shared",
      label: "stg",
      status: "active",
      admission_state: "paused",
      upstream_email: null,
      upstream_account_id: null,
      daily_usage_policy: "{}",
      daily_usage_revision: 2,
      expires_at: "2026-07-25T00:00:00.000Z",
      last_refresh_at: null,
      created_at: "2026-07-24T00:00:00.000Z",
      updated_at: "2026-07-24T00:00:00.000Z"
    });
    expect(JSON.stringify(publicRow)).not.toMatch(/access_token|refresh_token|bearer/i);
    expect(Object.keys(publicRow).sort()).toEqual([
      ...(source === "chatgpt" ? ["admission_state"] : []),
      "capability_source", "created_at", "expires_at", "id", "kind", "label", "last_refresh_at", "status", "updated_at",
      "upstream_account_id", "upstream_email"
    ]);
  });
});

describe("Credential admin APIs", () => {
  it("creates, imports, and lists credentials without echoing secrets", async () => {
    const fixture = makeFixture();
    const create = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: {
        capability_source: "grok",
        label: "grok-staging"
      }
    });
    expect(create.status).toBe(201);
    const created = await create.json() as { credential: { id: string; capability_source: string; status: string } };
    expect(created.credential).toMatchObject({ capability_source: "grok", status: "pending_credential" });
    expect(created.credential.id).toMatch(/^credential_/);
    expect(JSON.stringify(created)).not.toMatch(/access_token|secret/i);

    const imported = await admin(fixture, `https://api.trustedtunnel.app/admin/credentials/${created.credential.id}/import`, {
      method: "POST",
      body: {
        access_token: "super-secret-token",
        refresh_token: "super-secret-refresh",
        oidc_issuer: "https://auth.x.ai",
        oidc_client_id: "grok-build"
      }
    });
    expect(imported.status).toBe(201);
    const importBody = await imported.json() as { diagnostics: { secrets_echoed: boolean }; credential: unknown };
    expect(importBody.diagnostics.secrets_echoed).toBe(false);
    expect(JSON.stringify(importBody)).not.toContain("super-secret");

    const listed = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", { method: "GET" });
    expect(listed.status).toBe(200);
    const listBody = await listed.json() as { credentials: Array<{ id: string }> };
    expect(listBody.credentials.some((credential) => credential.id === created.credential.id)).toBe(true);
    expect(fixture.db.controlChanges.map((row) => row.action)).toEqual([
      "credential.grok_create",
      "credential.grok_import"
    ]);
  });

  it("allows multiple credentials for the same source and lists ChatGPT before Grok", async () => {
    const fixture = makeFixture();
    const create = (capability_source: string, label: string) => admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: { capability_source, label }
    });
    expect((await create("grok", "grok-prod")).status).toBe(201);
    expect((await create("grok", "grok-prod-2")).status).toBe(201);
    expect((await create("chatgpt", "team")).status).toBe(201);
    const invalid = await create("codex", "old provider name");
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({ error: { code: "invalid_capability_source" } });
    const listed = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", { method: "GET" });
    const body = await listed.json() as { credentials: Array<{ capability_source: string; label: string }> };
    const listedPairs = body.credentials.map((credential) => [credential.capability_source, credential.label]);
    expect(listedPairs[0]).toEqual(["chatgpt", "team"]);
    expect(listedPairs.slice(1)).toEqual(expect.arrayContaining([["grok", "grok-prod"], ["grok", "grok-prod-2"]]));
    expect(listedPairs).toHaveLength(3);
    expect(fixture.db.controlChanges.map((row) => row.action)).toEqual([
      "credential.grok_create", "credential.grok_create", "credential.chatgpt_create"
    ]);
  });

  it("imports Grok OIDC refresh metadata without echoing it", async () => {
    const fixture = makeFixture();
    const createdResponse = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: {
        capability_source: "grok",
        label: "grok-prod"
      }
    });
    const created = await createdResponse.json() as { credential: { id: string } };
    const imported = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/credentials/${created.credential.id}/import`,
      {
        method: "POST",
        body: {
          access_token: "grok-access-secret",
          refresh_token: "grok-refresh-secret",
          oidc_issuer: "https://auth.x.ai",
          oidc_client_id: "grok-public-client"
        }
      }
    );

    expect(imported.status).toBe(201);
    const body = await imported.json();
    expect(JSON.stringify(body)).not.toMatch(/grok-access-secret|grok-refresh-secret|grok-public-client/);
    const stored = fixture.tokenAuthority.grokTokensByName.get(created.credential.id)?.credential;
    expect(stored).toMatchObject({
      oidc_client_id: "grok-public-client"
    });
    expect(stored).not.toHaveProperty("oidc_issuer");
  });

  it("exposes the credential admin API on the CLI admin hostname", async () => {
    const fixture = makeFixture();
    const response = await handleRequest(new Request("https://api.trustedtunnel.app/admin/credentials", {
      headers: { Authorization: "Bearer admin-secret" }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ credentials: [] });
  });
});

describe("Grok credential authority path", () => {
  it("fails locally without Grok credential material and does not read a Worker secret", async () => {
    const fetchMock = vi.fn(async () => new Response("should-not-run"));
    const fixture = makeFixture();
    fixture.deps.fetch = fetchMock;
    const plaintext = "cfwd_test_grok_key_aaaaaaaaaaaaaaaaaa";
    seedUser(fixture.db, { id: "user_1", email: "u@example.com" });
    seedCredential(fixture.db, { id: "sub_grok_empty", capability_source: "grok", label: "grok-empty", expires_at: "2099-01-01T00:00:00.000Z" });
    seedKey(fixture.db, {
      id: "key_1",
      user_id: "user_1",
      key_prefix: keyPrefix(plaintext),
      key_hash: await hmacSha256Hex(fixture.env.API_KEY_HASH_PEPPER, plaintext),
      bindings: { "surface:grok": "sub_grok_empty" }
    });

    const response = await handleRequest(new Request("https://grok.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${plaintext}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ model: "grok-4.5", input: "hi" })
    }), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(503);
    const body = await response.json() as { error?: { code?: string; message?: string; type?: string } };
    expect(JSON.stringify(body).toLowerCase()).toMatch(/unavailable|subscription|credential|account/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves Grok via imported Credential Slot DO material without secret fallback", async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ id: "resp_ok", object: "response", status: "completed" }),
      { status: 200 }
    ));
    const fixture = makeFixture();
    fixture.deps.fetch = fetchMock;
    const plaintext = "cfwd_test_grok_key_aaaaaaaaaaaaaaaaaa";
    seedUser(fixture.db, { id: "user_1", email: "u@example.com" });
    seedCredential(fixture.db, {
      id: "sub_grok",
      capability_source: "grok",
      label: "grok-prod",
      expires_at: "2099-01-01T00:00:00.000Z"
    });
    seedKey(fixture.db, {
      id: "key_1",
      user_id: "user_1",
      key_prefix: keyPrefix(plaintext),
      key_hash: await hmacSha256Hex(fixture.env.API_KEY_HASH_PEPPER, plaintext),
      bindings: { "surface:grok": "sub_grok" }
    });
    await fixture.env.TOKEN_AUTHORITY.get(
      fixture.env.TOKEN_AUTHORITY.idFromName("sub_grok")
    ).save("grok", "sub_grok", {
      access_token: "do-access-token",
      refresh_token: "do-refresh",
      expires_at: "2099-01-01T00:00:00.000Z",
      status: "active"
    });

    const response = await handleRequest(new Request("https://grok.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${plaintext}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ model: "grok-4.5", input: "hi" })
    }), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
    const firstCall = fetchMock.mock.calls[0] as unknown as [unknown, RequestInit | undefined];
    const auth = new Headers(firstCall[1]?.headers).get("Authorization");
    expect(auth).toBe("Bearer do-access-token");
  });
});

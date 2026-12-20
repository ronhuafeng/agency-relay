import { expect, it } from "vitest";
import { assertCompletedSse } from "./oracles";
import { withCreditCleanup, type OwnedCreditKey } from "./credit-cleanup";
import { admin, assertJsonShape, call, expectTerminal, isRecord, languageModel, parseJson } from "./runtime";

it("admits Codex and Grok surface credits independently", async () => {
  const credentials = await activeCredentials();
  const displayName = `Live Credits ${process.env.GITHUB_RUN_ID ?? "manual"}`;
  const created = await admin("POST", "/admin/services", { display_name: displayName });
  expect(created.status).toBe(201);
  assertJsonShape(created.json, { user: { id: expect.any(String), account_kind: "service", display_name: displayName } });
  const userId = (created.json as { user: { id: string } }).user.id;
  const keys: OwnedCreditKey[] = [];
  await withCreditCleanup(userId, keys, async () => {
    for (const surface of ["codex", "grok"]) {
      const credited = await admin("PUT", `/admin/users/${userId}/credits/${surface}`, { monthly_allowance: 1 });
      expect(credited.status).toBe(200);
    }
    const first = await issue(userId, ["surface:codex"], [{ surface_grant: "surface:codex", credential_id: credentials.codex }], keys);
    const second = await issue(userId, ["surface:codex", "surface:grok"], [
      { surface_grant: "surface:codex", credential_id: credentials.codex },
      { surface_grant: "surface:grok", credential_id: credentials.grok }
    ], keys);
    const codexModel = await codexModelId(first.token);
    const codexBody = JSON.stringify({
      model: codexModel,
      instructions: "Reply concisely.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Reply exactly OK." }] }],
      store: false,
      stream: true
    });
    const admitted = await call("https://api.trustedtunnel.app/v1/responses", first.token, {
      method: "POST",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      body: codexBody
    }, 180_000);
    expect(admitted.status).toBe(200);
    expect(admitted.contentType.toLowerCase()).toContain("text/event-stream");
    assertCompletedSse(admitted.text);
    const denied = await call("https://api.trustedtunnel.app/v1/responses", second.token, {
      method: "POST",
      headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
      body: codexBody
    }, 60_000);
    expect(denied.status).toBe(429);
    assertJsonShape(parseJson(denied.text), { error: { code: "surface_credit_exhausted" } });
    const grokModel = await languageModel("https://grok.trustedtunnel.app", second.token);
    expectTerminal(await call("https://grok.trustedtunnel.app/v1/responses", second.token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: grokModel, input: "Reply exactly OK.", stream: false })
    }, 180_000));
    const credits = await admin("GET", `/admin/users/${userId}/credits`);
    expect(credits.status).toBe(200);
    assertJsonShape(credits.json, {
      states: expect.arrayContaining([
        expect.objectContaining({ surface_grant: "surface:codex", consumed_credits: 1, remaining_credits: 0 }),
        expect.objectContaining({ surface_grant: "surface:grok", consumed_credits: 1, remaining_credits: 0 })
      ])
    });
  });
}, 600_000);

async function activeCredentials(): Promise<{ codex: string; grok: string }> {
  const listed = await admin("GET", "/admin/credentials");
  expect(listed.status).toBe(200);
  assertJsonShape(listed.json, { credentials: expect.any(Array) });
  const credentials = isRecord(listed.json) && Array.isArray(listed.json.credentials) ? listed.json.credentials.filter(isRecord) : [];
  const active = (source: string) => credentials.find((row) => row.capability_source === source && row.status === "active");
  const chatgpt = active("chatgpt");
  const grok = active("grok");
  assertJsonShape(chatgpt, { id: expect.any(String) });
  assertJsonShape(grok, { id: expect.any(String) });
  return { codex: (chatgpt as { id: string }).id, grok: (grok as { id: string }).id };
}

async function issue(userId: string, scopes: string[], bindings: Array<{ surface_grant: string; credential_id: string }>, keys: OwnedCreditKey[]): Promise<{ id: string; token: string }> {
  const issued = await admin("POST", `/admin/users/${userId}/keys`, {
    name: "Live key",
    scopes,
    credential_bindings: bindings,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
  });
  if (isRecord(issued.json) && isRecord(issued.json.key) && typeof issued.json.key.id === "string") {
    keys.push({ id: issued.json.key.id, token: typeof issued.json.api_key === "string" ? issued.json.api_key : undefined });
  }
  expect(issued.status).toBe(201);
  assertJsonShape(issued.json, { key: { id: expect.any(String) }, api_key: expect.any(String) });
  const body = issued.json as { key: { id: string }; api_key: string };
  return { id: body.key.id, token: body.api_key };
}

async function codexModelId(key: string): Promise<string> {
  const catalog = await call("https://api.trustedtunnel.app/v1/models", key);
  expect(catalog.status).toBe(200);
  const body = parseJson(catalog.text);
  assertJsonShape(body, { models: expect.any(Array) });
  const slug = isRecord(body) && Array.isArray(body.models)
    ? body.models.filter(isRecord).map((model) => model.slug).find((id) => typeof id === "string" && !/audio|realtime|transcribe|tts|whisper|image|embedding|moderation/i.test(id))
    : undefined;
  expect(slug).toEqual(expect.any(String));
  return slug as string;
}

import { attachment, uploadAndRead } from "./attachment";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { HOST, call, env, expectJson, isRecord, type LiveResponse } from "../support";

// Never substitute a team key. A personal key alone does not authorize an attachment destination.
const personalKey = () => env("LIVE_PERSONAL_CHATGPT_TEST_KEY");
const room = process.env.LIVE_PERSONAL_CHATGPT_TEST_ROOM?.trim();
const enabled = Boolean(process.env.LIVE_PERSONAL_CHATGPT_TEST_KEY?.trim());
const personal = it.runIf(enabled);

it.runIf(enabled && process.env.LIVE_REAPPLY_VOICE === "1")("reapplies the current personal voice and reads it back", async () => {
  const settings = HOST.codex + "/backend-api/settings/";
  const read = async () => {
    const data = expectJson(await call(settings + "voices?voice_mode=wingman&spoken_language=en", personalKey()));
    if (!isRecord(data) || typeof data.selected !== "string" || !Array.isArray(data.voices)
      || !data.voices.some(v => v.voice === data.selected)) throw new Error("Missing current voice");
    return data.selected;
  };
  const voice = await read();
  const response = await call(settings + "account_user_setting?feature=voice_name&value=" + encodeURIComponent(voice),
    personalKey(), { method: "PATCH", redirect: "error" });
  check(response, "Voice PATCH");
  expect(await read() === voice).toBe(true);
});

it.runIf(enabled && room)("uploads one private test attachment and reads its issued content path", async () => {
  if (!room || !/^[\w-]{1,200}$/.test(room)) throw new Error("Invalid test room");
  await uploadAndRead(personalKey(), room);
});

function check(response: LiveResponse, operation: string) {
  if (response.status >= 200 && response.status < 300) return;
  const code = ["personal_connection_required", "personal_connection_unavailable", "invalid_voice_setting",
    "insufficient_quota", "billing_not_active", "rate_limit_exceeded", "invalid_api_key", "model_not_found",
    "insufficient_permissions", "unsupported_country_region_territory"].find(value => response.text.includes(value));
  throw new Error(operation + " HTTP " + response.status + (code ? " " + code : ""));
}

personal("issues a short-lived Realtime client secret without caching it", async () => {
  const response = await call(HOST.codex + "/v1/realtime/client_secrets", personalKey(), {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: 60 },
      session: { type: "realtime", model: "gpt-realtime-1.5" } })
  });
  check(response, "Realtime credential");
  const data = expectJson(response, response.status);
  expect(isRecord(data) && typeof data.value === "string" && Boolean(data.value.trim())
    && typeof data.expires_at === "number" && data.expires_at > Date.now() / 1000).toBe(true);
  expect(response.headers.get("cache-control")).toContain("no-store");
});

// These are negative cases, independent of successful reads of issued resources.
const missing = randomUUID();
const files = "/backend-api/messaging/rooms/" + missing + "/files";
const estuary = "/backend-api/estuary/";
for (const [operation, path] of [
  ["room upload", files],
  ["file metadata", files + "/file-" + missing],
  ["content", estuary + "content?id=file-" + missing],
  ["decryption proxy", estuary + "decryption_proxy?token=invalid-" + missing],
  ["encrypted content", estuary + "public_content/enc/" + missing],
  ["video status", "/v1/videos/video_" + missing.replaceAll("-", "")]
]) {
  personal("rejects an unknown resource for " + operation, async () => {
    const response = await call(HOST.codex + path, personalKey(), {
      ...(path === files ? { method: "POST", body: attachment() } : {}), redirect: "manual"
    });
    console.info("personal rejection", operation, response.status);
    expect([400, 404, 422]).toContain(response.status);
    expect(/personal_connection_(required|unavailable)/.test(response.text)).toBe(false);
  });
}

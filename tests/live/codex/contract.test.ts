import { expect, it } from "vitest";
import { HOST, call, codexLanguageModel, env, bytesToUtf8 } from "../support";
import { StorySocket } from "../websocket";
import { SocketOutcome } from "../oracles";
import { assertNoSecret, parseJson } from "../runtime";

it.each(["/backend-api/codex/responses", "/v1/responses"])("completes Codex Responses over WebSocket at %s", async path => {
  const key = env("MINI_ONLY_CODEX_SURFACE_API_KEY");
  const model = await codexLanguageModel(key);
  const socket = await StorySocket.connect(HOST.codex.replace("https:", "wss:") + path, {
    Authorization: `Bearer ${key}`, "OpenAI-Beta": "responses_websockets=2026-02-06"
  });
  try {
    socket.sendText(JSON.stringify({
      type: "response.create", model, store: false, instructions: "Reply concisely.",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Reply exactly OK." }] }],
      tools: []
    }));
    const outcome = new SocketOutcome("responses");
    await socket.waitFor(message => {
      if (message.kind !== "text") return false;
      const text = bytesToUtf8(message.data);
      assertNoSecret(text, key);
      return outcome.observe(parseJson(text));
    }, 180_000);
  } finally {
    socket.close();
  }
}, 240_000);

it("rejects a Codex response with an unknown stream option", async () => {
  const model = await codexLanguageModel(env("MINI_ONLY_CODEX_SURFACE_API_KEY"));
  const response = await call(`${HOST.codex}/backend-api/codex/responses`, env("MINI_ONLY_CODEX_SURFACE_API_KEY"), {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      instructions: "Reply concisely.",
      input: [{ role: "user", content: [{ type: "input_text", text: "ignored" }] }],
      store: false,
      stream_options: { reasoning_summary_delivery: "sequential_cutoff", extra: true }
    })
  });
  expect(response.status).toBe(400);
});

it("rejects malformed Codex response JSON", async () => {
  const response = await call(`${HOST.codex}/backend-api/codex/responses`, env("MINI_ONLY_CODEX_SURFACE_API_KEY"), {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json"
    },
    body: Uint8Array.from([0xff])
  });
  expect(response.status).toBe(400);
});

it("rejects the same malformed legacy Responses body", async () => {
  const response = await call(`${HOST.codex}/v1/responses`, env("MINI_ONLY_CODEX_SURFACE_API_KEY"), {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json"
    },
    body: Uint8Array.from([0xff])
  });
  expect(response.status).toBe(400);
});

it("accepts a unary Codex response or a controlled 400", async () => {
  const key = env("MINI_ONLY_CODEX_SURFACE_API_KEY");
  const model = await codexLanguageModel(key);
  const response = await call(`${HOST.codex}/backend-api/codex/responses`, key, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      instructions: "Reply concisely.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Reply exactly OK." }] }],
      store: false,
      stream: false
    })
  }, 180_000);
  expect([200, 400]).toContain(response.status);
  if (response.status === 200) {
    expect(response.contentType.toLowerCase()).toContain("application/json");
  }
});

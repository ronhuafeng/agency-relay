import { chromium } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { it } from "vitest";
import { HOST, call, env, expectJson, assertImage } from "../support";
import { isRecord } from "../runtime";
import { waveAudio } from "../oracles";
import { modelFor } from "./model";
import { liveModels, offer, socketSpeech } from "./live-session";

const key = () => env("LIVE_ONLY_CODEX_SURFACE_API_KEY");

// These probes deliberately fail on a rejected or incomplete task. Never gate the daily graph on them.
it("synthesizes independent speech", async () => {
  const response = await call(HOST.codex + "/v1/audio/speech", key(), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", input: "Agency Relay", voice: "alloy", response_format: "wav" })
  });
  if (response.status !== 200) {
    const reason = ["billing_not_active", "insufficient_quota", "rate_limit_exceeded"].find(code => response.text.includes(code));
    throw new Error(`Speech HTTP ${response.status}` + (reason ? " " + reason : ""));
  }
  waveAudio(response.bytes);
});

it.each(liveModels)("answers on standalone Live with %s", model => socketSpeech(key(), model, true));

it("returns a PDF page image after opening the document", async () => {
  const id = randomUUID();
  const model = await modelFor("image");
  async function search(commands: object) {
    const response = await call(HOST.codex + "/backend-api/codex/alpha/search", key(), {
      method: "POST", headers: { "Content-Type": "application/json", "session-id": id, "thread-id": id },
      body: JSON.stringify({ id, model, commands, settings: { external_web_access: true } })
    });
    const data = expectJson(response);
    if (!isRecord(data) || !Array.isArray(data.results)) throw new Error("No search results");
    return data.results.filter(isRecord);
  }
  const opened = await search({ open: [{ ref_id: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf" }] });
  const ref_id = opened[0]?.ref_id;
  if (typeof ref_id !== "string") throw new Error("Missing document reference");
  const pages = await search({ screenshot: [{ ref_id, pageno: 0 }] });
  for (const page of pages) {
    const bytes = page.b64_json ?? page.image_url;
    if (typeof bytes === "string" && !bytes.startsWith("http")) {
      assertImage(Buffer.from(bytes.replace(/^data:image\/[^;]+;base64,/, ""), "base64"));
      return;
    }
  }
  throw new Error("No inline screenshot artifact");
});

it("creates a call via the backend Live POST", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const sdp = await page.evaluate(async () => {
      const pc = new RTCPeerConnection();
      pc.addTransceiver("audio");
      pc.createDataChannel("oai-events");
      await pc.setLocalDescription(await pc.createOffer());
      return pc.localDescription!.sdp;
    });
    await offer(key(), liveModels[0], sdp, "Reply briefly.", "live");
  } finally { await browser.close(); }
});

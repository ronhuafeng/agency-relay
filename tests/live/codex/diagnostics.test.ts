import { chromium } from "@playwright/test";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { HOST, call, env, expectJson, imageType } from "../support";
import { isRecord, sleep } from "../runtime";
import { waveAudio } from "../oracles";
import { modelFor } from "./model";
import { liveModels, offer, socketSpeech } from "./live-session";

const key = () => env("MINI_ONLY_CODEX_SURFACE_API_KEY");

// These probes deliberately fail on a rejected or incomplete task. Never gate the daily graph on them.
it("synthesizes independent speech", async () => {
  const response = await call(HOST.codex + "/v1/audio/speech", key(), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", input: "Agency Relay", voice: "alloy", response_format: "wav" })
  });
  if (response.status !== 200) {
    throw new Error(`Speech HTTP ${response.status}` + (response.text.includes("billing_not_active") ? " billing_not_active" : ""));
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
      imageType(Buffer.from(bytes.replace(/^data:image\/[^;]+;base64,/, ""), "base64"));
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
    await offer(key(), liveModels[0], sdp, "Reply briefly.", true);
  } finally { await browser.close(); }
});

it.each(liveModels)("identifies two changes visible only in H.264 frames with %s", async model => {
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  try {
    const page = await browser.newPage();
    // Only the offer and answer cross the browser boundary. Keep credentials in Node.
    const handle = await page.evaluateHandle(async () => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      const ctx = new AudioContext();
      await ctx.resume();
      const mic = ctx.createMediaStreamDestination();
      pc.addTrack(mic.stream.getAudioTracks()[0], mic.stream);
      const video = pc.addTransceiver("video", { direction: "sendonly" });
      const codecs = RTCRtpSender.getCapabilities("video")!.codecs.filter(c => c.mimeType === "video/H264");
      if (!codecs.length) throw new Error("Browser lacks H.264");
      video.setCodecPreferences(codecs);
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const paint = canvas.getContext("2d")!;
      const track = canvas.captureStream(12).getVideoTracks()[0];
      const channel = pc.createDataChannel("oai-events");
      const state = { started: false, output: "", error: false, delegated: false, color: "gray" };
      channel.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === "session.started") state.started = true;
        if (message.type === "error") state.error = true;
        if (message.type === "delegation.created") state.delegated = true;
        if (message.type === "output_transcript.added") state.output += message.item.text;
      };
      setInterval(() => {
        paint.fillStyle = state.color;
        paint.fillRect(0, 0, 640, 480);
        paint.fillStyle = "white";
        paint.fillRect(Date.now() / 10 % 550, 210, 80, 60);
      }, 70);
      await pc.setLocalDescription(await pc.createOffer());
      return { pc, ctx, mic, video, track, channel, state };
    });
    const sdp = await handle.evaluate(({ pc }) => pc.localDescription!.sdp);
    const { answer } = await offer(key(), model, sdp,
      "Each time you hear Agency Relay, answer with just the current background color in English.");
    expect(/^m=video [1-9]/m.test(answer) && /H264\/90000/i.test(answer)).toBe(true);
    await handle.evaluate(({ pc }, sdp) => pc.setRemoteDescription({ type: "answer", sdp }), answer);
    await page.waitForFunction(h => h.state.started, handle, { timeout: 20_000 });
    await handle.evaluate(async h => {
      await h.video.sender.replaceTrack(h.track);
      h.channel.send(JSON.stringify({ type: "session.context.append",
        content: [{ type: "input_text", text: "The camera is on." }] }));
    });
    const audio = readFileSync(new URL("./fixtures/probe.wav", import.meta.url)).toString("base64");
    const palette = ["red", "blue", "yellow", "green"];
    let previous = 0, matches = 0;
    for (let turn = 0; turn < 2; turn++) {
      const [color] = palette.splice(randomInt(palette.length), 1);
      await handle.evaluate((h, value) => { h.state.color = value; }, color);
      await sleep(3500);
      await handle.evaluate(async (h, audio) => {
        const source = h.ctx.createBufferSource();
        source.buffer = await h.ctx.decodeAudioData(Uint8Array.from(atob(audio), c => c.charCodeAt(0)).buffer);
        source.connect(h.mic);
        h.state.output = "";
        source.start();
      }, audio);
      await sleep(8000);
      const result = await handle.evaluate(async h => {
        let frames = 0;
        (await h.video.sender.getStats()).forEach(s => { if (s.type === "outbound-rtp") frames += s.framesSent; });
        const { output, color, delegated, error } = h.state;
        return { frames, delegated, error, matched: output.toLowerCase().replace(/[^a-z]/g, "") === color };
      });
      console.info("Video frames", result);
      expect(result.error).toBe(false);
      expect(result.frames).toBeGreaterThan(previous);
      previous = result.frames;
      if (result.matched) matches++;
    }
    expect(matches).toBe(2);
  } finally { await browser.close(); }
}, 90_000);

// Local opt-in only. A shared key must never be substituted for an owner's test connection.
const personalKey = process.env.MINI_PERSONAL_CHATGPT_TEST_KEY?.trim();
const room = process.env.MINI_PERSONAL_CHATGPT_TEST_ROOM?.trim();

it.runIf(personalKey && process.env.LIVE_REAPPLY_VOICE === "1")("reapplies the current personal voice and reads it back", async () => {
  const settings = HOST.codex + "/backend-api/settings/";
  const read = async () => {
    const data = expectJson(await call(settings + "voices?voice_mode=wingman&spoken_language=en", personalKey));
    if (!isRecord(data) || typeof data.selected !== "string" || !Array.isArray(data.voices)
      || !data.voices.some(v => v.voice === data.selected)) throw new Error("Missing current voice");
    return data.selected;
  };
  const voice = await read();
  const response = await call(settings + "account_user_setting?feature=voice_name&value=" + encodeURIComponent(voice),
    personalKey, { method: "PATCH", redirect: "error" });
  expect(response.status).toBeGreaterThanOrEqual(200);
  expect(response.status).toBeLessThan(300);
  expect(await read() === voice).toBe(true);
});

it.runIf(personalKey && room)("uploads one private test attachment and reads its issued content path", async () => {
  if (!room || !/^[\w-]{1,200}$/.test(room)) throw new Error("Invalid test room");
  const base = HOST.codex + "/backend-api/messaging/rooms/" + room + "/files";
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
    await page.setContent('<body style="background:blue"></body>');
    const bytes = await page.screenshot();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "probe.png");
    const created = await call(base, personalKey, { method: "POST", body: form, redirect: "error" });
    if (![200, 201].includes(created.status)) throw new Error(`Upload HTTP ${created.status}`);
    const file = expectJson(created, created.status);
    if (!isRecord(file) || typeof file.id !== "string" || !/^[\w-]{1,200}$/.test(file.id)) throw new Error("Missing attachment ID");
    const metadata = expectJson(await call(base + "/" + file.id, personalKey));
    if (!isRecord(metadata) || metadata.id !== file.id || metadata.mime_type !== "image/png"
      || typeof metadata.download_url !== "string") throw new Error("Wrong attachment metadata");
    let target: URL;
    try { target = new URL(metadata.download_url, "https://chatgpt.com/backend-api/"); }
    catch { throw new Error("Invalid attachment URL"); }
    const match = /^\/(?:backend-api\/)?(estuary\/(?:content\/?|decryption_proxy|public_content\/enc\/[\w-]{1,200}))$/.exec(target.pathname);
    if (!match || !["https://chatgpt.com", HOST.codex].includes(target.origin) || target.username || target.password) {
      throw new Error("No recognized first-party content path");
    }
    const result = await call(HOST.codex + "/backend-api/" + match[1] + target.search, personalKey, { redirect: "error" });
    expect(result.status).toBe(200);
    expect(result.bytes.equals(bytes)).toBe(true);
  } finally { await browser.close(); }
});

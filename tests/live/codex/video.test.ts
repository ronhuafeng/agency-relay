import { chromium, type Page } from "@playwright/test";
import { it } from "vitest";
import { readFileSync } from "node:fs";
import { HOST, call, env } from "../support";
import { completedSseText } from "../oracles";
import { modelFor } from "./model";
import { liveModels, offer } from "./live-session";
async function inspect(key: string, png: string) {
  const response = await call(HOST.codex + "/backend-api/codex/responses", key, {
    method: "POST", headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({ model: await modelFor("image"), store: false, stream: true, instructions: "Describe the camera view briefly.",
      input: [{ role: "user", content: [{ type: "input_text", text: "What do you see?" }, { type: "input_image", image_url: png }] }] })
  }, 30_000);
  if (response.status !== 200) throw new Error("Image inspection failed");
  return completedSseText(response.text).trim();
}

async function connection(page: Page) {
  return page.evaluateHandle(async () => {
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
    const channel = pc.createDataChannel("oai-events");
    const events: { type: string; role?: string; item?: { id: string; target: string; type: string } }[] = [];
    channel.onmessage = event => {
      const m = JSON.parse(event.data);
      if (["session.started", "error", "turn.done", "delegation.created"].includes(m.type)) {
        events.push({ type: m.type, role: m.turn?.role,
          item: m.type === "delegation.created" ? { type: m.item.type, id: m.item.id, target: m.item.target } : undefined });
      }
    };
    await pc.setLocalDescription(await pc.createOffer());
    return { pc, ctx, mic, video, canvas, channel, events };
  });
}

// A client can answer a delegation using its current frame. Do not execute arbitrary tool requests.
for (const model of [...liveModels, "gpt-live-1.1-codex"]) {
  it("supports a spoken exchange with the camera on using " + model, async () => {
    const key = env("MINI_ONLY_CODEX_SURFACE_API_KEY");
    const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
    try {
      const page = await browser.newPage();
      const h = await connection(page);
      const sdp = await h.evaluate(({ pc }) => pc.localDescription!.sdp);
      const { answer } = await offer(key, model, sdp, "Talk with me about what I am showing you on camera.");
      await h.evaluate(({ pc }, sdp) => pc.setRemoteDescription({ type: "answer", sdp }), answer);
      await page.waitForFunction(h => h.events.some(e => e.type === "session.started"), h, { timeout: 20_000 });
      await h.evaluate(async ({ canvas, video, channel }) => {
        const g = canvas.getContext("2d")!;
        g.fillStyle = "white";
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.fillStyle = "blue";
        g.fillRect(160, 80, 320, 320);
        await video.sender.replaceTrack(canvas.captureStream(12).getVideoTracks()[0]);
        setInterval(() => {
          g.fillStyle = Date.now() % 200 < 100 ? "#eee" : "#fff";
          g.fillRect(0, 0, 8, 8);
        }, 80);
        channel.send(JSON.stringify({ type: "session.context.append",
          content: [{ type: "input_text", text: "The camera is on." }] }));
      });
      await page.waitForFunction(async ({ video }) => {
        let sent = false;
        (await video.sender.getStats()).forEach(s => { if (s.type === "outbound-rtp" && s.framesSent > 0) sent = true; });
        return sent;
      }, h, { timeout: 12_000 });

      const wav = readFileSync(new URL("./fixtures/shape.wav", import.meta.url)).toString("base64");
      let cursor = await h.evaluate(async ({ ctx, mic, events }, data) => {
        const source = ctx.createBufferSource();
        source.buffer = await ctx.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer);
        source.connect(mic);
        const start = events.length;
        source.start();
        return start;
      }, wav);
      for (;;) {
        await page.waitForFunction(({ h, cursor }) => h.events.length > cursor, { h, cursor });
        const event = await h.evaluate((state, index) => state.events[index], cursor++);
        if (event.type === "error") throw new Error("Video session rejected an event");
        if (event.type === "delegation.created") {
          const item = event.item;
          if (!item?.id || item.type !== "delegation" || item.target !== "client") throw new Error("Invalid client delegation");
          const text = await inspect(key, await h.evaluate(({ canvas }) => canvas.toDataURL()));
          await h.evaluate(({ channel }, message) => channel.send(JSON.stringify(message)), {
            type: "delegation.context.append", delegation_item_id: item.id, channel: "speakable",
            content: [{ type: "input_text", text }]
          });
          console.info("video client handled a delegation", model);
        }
        if (event.type === "turn.done" && event.role === "assistant") break;
      }
      await page.waitForFunction(async ({ pc }) => {
        let audible = false;
        (await pc.getStats()).forEach(s => {
          if (s.type === "inbound-rtp" && s.kind === "audio" && s.totalAudioEnergy > 0) audible = true;
        });
        return audible;
      }, h, { timeout: 10_000 });
    } finally { await browser.close(); }
  }, 120_000);
}

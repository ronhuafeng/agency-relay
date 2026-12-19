import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { RTCPeerConnection, usePCMU } from "werift";
import { HOST, env } from "../support";
import { projectRtcStats } from "./realtime-diagnostics";
import { waveAudio } from "../oracles";
import { isRecord, parseJson } from "../runtime";
import { StorySocket } from "../websocket";
import { alpha, liveModels, offer, socketSpeech } from "./live-session";

function transcript(text: string) {
  const event = parseJson(text);
  if (!isRecord(event) || event.type === "error") throw new Error("Realtime event error");
  return event.type === "input_transcript.added" && isRecord(event.item) && typeof event.item.text === "string"
    ? event.item.text : "";
}

function ulaw(sample: number): number {
  const bias = 0x84;
  const clip = 32635;
  let sign = (sample >> 8) & 0x80;
  if (sign) {
    sample = -sample;
  }
  if (sample > clip) {
    sample = clip;
  }
  sample += bias;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent -= 1, mask >>= 1) {
    // Find the highest set bit after the bias.
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function pcmuFrames(bytes: Buffer): Buffer[] {
  const { pcm, sampleRate } = waveAudio(bytes);
  expect(sampleRate).toBe(24000);
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples: number[] = [];
  for (let i = 0; i + 1 < pcm.byteLength; i += 6) {
    samples.push(view.getInt16(i, true));
  }
  const frames: Buffer[] = [];
  for (let i = 0; i < samples.length; i += 160) {
    const frame = Buffer.alloc(160, 0xff);
    for (let j = 0; j < 160 && i + j < samples.length; j += 1) {
      frame[j] = ulaw(samples[i + j] ?? 0);
    }
    frames.push(frame);
  }
  for (let n = 0; n < 20; n += 1) {
    frames.push(Buffer.alloc(160, 0xff));
  }
  return frames;
}

function rtp(sequence: number, timestamp: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(12);
  header[0] = 0x80;
  header.writeUInt16BE(sequence & 0xffff, 2);
  header.writeUInt32BE(timestamp >>> 0, 4);
  header.writeUInt32BE(1, 8);
  return Buffer.concat([header, payload]);
}

const models = process.env.LIVE_SINGLE_CALL === "1" ? [liveModels[0]] : liveModels;
it.each(models)("handles speech interruption and both observers with %s", async model => {
  const key = env("MINI_ONLY_CODEX_SURFACE_API_KEY");
  const wav = readFileSync(new URL("./fixtures/probe.wav", import.meta.url));
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  const observers: StorySocket[] = [];
  let input = "", eventError = false, talking = false, overlap = 0, loud = 0;
  let audioPackets = 0;
  const startedAt = performance.now();
  const disposers: (() => void)[] = [];
  const transition = (layer: string, state: string) => console.info("realtime_transport", {
    layer, state, elapsed_ms: Math.round(performance.now() - startedAt)
  });
  disposers.push(pc.iceGatheringStateChange.subscribe(state => transition("gathering", state)).unSubscribe);
  disposers.push(pc.iceConnectionStateChange.subscribe(state => transition("ice", state)).unSubscribe);
  disposers.push(pc.connectionStateChange.subscribe(state => transition("connection", state)).unSubscribe);
  try {
    const channel = pc.createDataChannel("oai-events");
    disposers.push(channel.stateChanged.subscribe(state => transition("data_channel", state)).unSubscribe);
    const snapshot = async (phase: string) => {
      let stats: ReturnType<typeof projectRtcStats> | null = null;
      try { stats = projectRtcStats((await pc.getStats()).values()); } catch { /* unavailable is not zero */ }
      console.info("realtime_transport", {
        phase, elapsed_ms: Math.round(performance.now() - startedAt),
        connection: pc.connectionState, gathering: pc.iceGatheringState, ice: pc.iceConnectionState,
        transports: pc.dtlsTransports.map(t => ({ ice: t.iceTransport.state, dtls: t.state })),
        data_channel: channel.readyState, stats
      });
    };
    channel.onmessage = (event) => {
      try { input += transcript(String(event.data)); } catch { eventError = true; }
    };
    pc.ontrack = (event) => {
      event.track.onReceiveRtp.subscribe(packet => {
        if (packet.payload.some((b: number) => (b & 127) < 83)) {
          loud++;
          if (talking) overlap++;
        }
        audioPackets += 1;
      });
    };
    const transceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
    transceiver.setCodecPreferences([usePCMU()]);
    await pc.setLocalDescription(await pc.createOffer());
    for (const transport of pc.dtlsTransports) {
      disposers.push(transport.onStateChange.subscribe(state => transition("dtls", state)).unSubscribe);
    }
    await snapshot("local_offer");
    const { callId, answer } = await offer(key, model, pc.localDescription!.sdp,
      "Repeat each phrase, then count slowly to twelve. When interrupted, repeat the new phrase immediately.");
    await pc.setRemoteDescription({ type: "answer", sdp: answer });
    await snapshot("remote_answer");
    for (const path of ["/live/" + callId, "/realtime?call_id=" + callId]) {
      observers.push(await StorySocket.connect(HOST.codex.replace("https:", "wss:") + "/v1" + path,
        { ...alpha, Authorization: "Bearer " + key }));
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(finish, 22_000);
      const subscriptions = [pc.connectionStateChange.subscribe(check), channel.stateChanged.subscribe(check)];
      function finish() { clearTimeout(timer); subscriptions.forEach(s => s.unSubscribe()); resolve(); }
      function check() { if (pc.connectionState === "connected" && channel.readyState === "open") finish(); }
      check();
    });
    await snapshot("connection_boundary");
    console.info("Realtime connection state", pc.connectionState);
    expect(pc.connectionState).toBe("connected");
    expect(channel.readyState).toBe("open");

    let sequence = 1;
    async function send(frame: Buffer, interrupt = false) {
      // PCMU uses both signs for silence. Count overlap only during voiced input.
      talking = interrupt && frame.some(b => (b & 127) < 83);
      await transceiver.sender.sendRtp(rtp(sequence, sequence * 160, frame));
      sequence++;
      await new Promise(resolve => setTimeout(resolve, 20));
      talking = false;
    }
    const silence = Buffer.alloc(160, 0xff);
    for (const frame of pcmuFrames(wav)) await send(frame);
    const deadline = Date.now() + 10_000;
    while (loud < 10 && Date.now() < deadline) await send(silence);
    expect(loud).toBeGreaterThanOrEqual(10);
    const interrupt = readFileSync(new URL("./fixtures/interrupt.wav", import.meta.url));
    for (const frame of pcmuFrames(interrupt)) await send(frame, true);
    const heard = (s: string) => /agency relay[\s\S]*purple turtle/i.test(s);
    const until = Date.now() + 8_000;
    while (!heard(input) && Date.now() < until) await send(silence);
    console.info("Realtime packets", { audioPackets, loud, overlap });
    expect(heard(input)).toBe(true);
    expect(overlap).toBeGreaterThan(0);
    for (const socket of observers) {
      let words = "";
      await socket.waitFor(message => {
        if (message.kind === "text") words += transcript(message.data.toString("utf8"));
        return heard(words);
      }, 4_000);
    }
    expect(eventError).toBe(false);
  } finally {
    observers.forEach(socket => socket.close());
    disposers.forEach(dispose => dispose());
    await pc.close();
  }
}, 90_000);

if (process.env.LIVE_SINGLE_CALL !== "1") {
  it("transcribes and answers on a standalone Realtime socket", () =>
    socketSpeech(env("MINI_ONLY_CODEX_SURFACE_API_KEY"), "gpt-realtime-1.5", false));
}

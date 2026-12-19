import { readFileSync } from "node:fs";
import { waveAudio } from "../oracles";
import { isRecord, parseJson, sleep } from "../runtime";
import { StorySocket, type SocketMessage } from "../websocket";
import { HOST, call } from "../support";

export const liveModels = ["gpt-live-1.2", "gpt-live-1.2-codex"] as const;
export const alpha = { "OpenAI-Alpha": "quicksilver=v2" };

export async function offer(key: string, model: string, sdp: string, instructions: string, legacy = false) {
  const path = legacy ? "live" : "realtime/calls?intent=quicksilver&architecture=avas";
  const response = await call(`${HOST.codex}/backend-api/codex/${path}`, key, {
    method: "POST",
    headers: { ...alpha, "Content-Type": "application/json" },
    body: JSON.stringify({ sdp, session: { model, instructions, delegation: { type: "client", ack_filler: false } } })
  }, 25_000);
  if (response.status !== 201) throw new Error(`WebRTC creation HTTP ${response.status}`);
  const callId = response.headers.get("location")?.split(/[?#]/)[0].split("/").filter(Boolean).at(-1);
  if (!callId || !/^rtc_[A-Za-z0-9_-]+$/.test(callId) ||
      !response.text.startsWith("v=") || !/^m=audio [1-9]/m.test(response.text) || /<html/i.test(response.text)) {
    throw new Error("Missing call ID or invalid audio answer");
  }
  return { callId, answer: response.text };
}

function decode(message: SocketMessage): Record<string, unknown> {
  if (message.kind !== "text") return {};
  const event = parseJson(message.data.toString("utf8"));
  if (!isRecord(event)) return {};
  if (event.type === "error") {
    throw new Error(isRecord(event.error) && event.error.code === "forbidden" ? "Session forbidden" : "Session rejected");
  }
  return event;
}

export async function socketSpeech(key: string, model: string, live: boolean) {
  const path = live ? "/v1/live" : "/v1/realtime";
  const socket = await StorySocket.connect(HOST.codex.replace("https:", "wss:") + path + "?model=" + encodeURIComponent(model),
    { Authorization: "Bearer " + key, ...(live ? alpha : {}) });
  try {
    socket.sendText(JSON.stringify({ type: "session.update", session: {
      instructions: "Repeat what you hear.",
      ...(live ? { delegation: { type: "client" } }
        : { type: "realtime", audio: { input: { turn_detection: null, transcription: { model: "gpt-4o-mini-transcribe" } } } })
    } }));
    await socket.waitFor(message => {
      const { type } = decode(message);
      return type === "session.updated" || (live && type === "session.started");
    }, 10_000);
    const { pcm, sampleRate } = waveAudio(readFileSync(new URL("./fixtures/probe.wav", import.meta.url)));
    if (sampleRate !== 24000) throw new Error("Expected 24 kHz");
    const audio = live ? Buffer.concat([pcm, Buffer.alloc(sampleRate * 4)]) : pcm;
    for (let i = 0; i < audio.length; i += 2400) {
      socket.sendText(JSON.stringify({
        type: live ? "input_audio.append" : "input_audio_buffer.append",
        audio: audio.subarray(i, i + 2400).toString("base64")
      }));
      await sleep(50);
    }
    if (!live) {
      socket.sendText(JSON.stringify({ type: "input_audio_buffer.commit" }));
      socket.sendText(JSON.stringify({ type: "response.create" }));
    }
    let heard = false, answered = false, completed = false;
    await socket.waitFor(message => {
      const event = decode(message);
      if (event.type === "response.done" && isRecord(event.response)) {
        if (event.response.status !== "completed") throw new Error("Realtime response failed");
        completed = true;
      }
      if (event.type === "turn.done") completed = true;
      const text = event.type === "input_transcript.added" && isRecord(event.item) ? event.item.text
        : event.type === "conversation.item.input_audio_transcription.completed" ? event.transcript : "";
      heard ||= typeof text === "string" && /agency relay/i.test(text);
      if (event.type === "response.output_audio.delta" || event.type === "output_audio.delta") {
        answered ||= typeof event.delta === "string" && Buffer.from(event.delta, "base64").some((b: number) => b !== 0);
      }
      return heard && answered && completed;
    }, 20_000).finally(() => console.info("Speech evidence", { heard, answered, completed }));
  } finally { socket.close(); }
}

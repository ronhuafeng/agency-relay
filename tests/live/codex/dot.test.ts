import { randomUUID } from "node:crypto";
import { it } from "vitest";
import { HOST, call, env, expectJson, isRecord } from "../support";
import { fetchLive, parseJson } from "../runtime";
import { StorySocket } from "../websocket";
import { uploadAndRead } from "./attachment";

const base = HOST.codex + "/backend-api";
const key = () => env("MINI_PERSONAL_CHATGPT_TEST_KEY");
const enabled = Boolean(process.env.MINI_PERSONAL_CHATGPT_TEST_KEY?.trim());
const writes = enabled && process.env.LIVE_DOT_WRITE === "1";
const probe = it.runIf(enabled);
const segment = (value: unknown): value is string => typeof value === "string" && /^[\w~-]{1,200}$/.test(value);

async function request(path: string, method = "GET", data?: object) {
  const response = await call(base + path, key(), { method, redirect: "error",
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}) });
  if (response.status < 200 || response.status >= 300) throw new Error("Dot HTTP " + response.status);
  return response;
}

async function json(path: string, method = "GET", data?: object) {
  const response = await request(path, method, data);
  const value = expectJson(response, response.status);
  if (!isRecord(value)) throw new Error("Expected Dot object");
  return value;
}

async function catalog() {
  const result: Record<string, unknown>[] = [];
  const query = new URLSearchParams({ limit: "25", include_room_preview: "false" });
  const seen = new Set<string>();
  for (;;) {
    const page = await json("/tbo?" + query);
    if (!Array.isArray(page.items)) throw new Error("Missing Dot list");
    result.push(...page.items.filter(isRecord));
    if (!page.cursor) return result;
    if (typeof page.cursor !== "string" || seen.has(page.cursor) || seen.size >= 20) throw new Error("Invalid Dot cursor");
    seen.add(page.cursor);
    query.set("cursor", page.cursor);
  }
}

probe("reads the account inventory", async () => {
  const inventory = await json("/wham/accounts/check");
  if (!Array.isArray(inventory.accounts) || !inventory.accounts.length) throw new Error("No account inventory");
});

probe("lists available Dots", async () => { await catalog(); });

probe("opens the primary Dot profile", async () => {
  const { profile } = await json("/tbo/primary");
  if (profile !== null && (!isRecord(profile) || !segment(profile.id))) throw new Error("Invalid primary profile");
});

async function personalRoom() {
  const mine = (v: Record<string, unknown>) => v.scope === "personal" && v.created_by_me !== false && (v.created_by_me === true || segment(v.owner_account_user_id))
    && !v.service_account_account_user_id && segment(v.id) && segment(v.messaging_room_id);
  const entries = (await catalog()).filter(mine);
  const selected = entries.find(v => v.is_primary === true) ?? (entries.length === 1 ? entries[0] : undefined);
  if (!selected) throw new Error("No unambiguous personally owned Dot");
  const dot = selected.is_primary === true ? (await json("/tbo/primary")).profile : await json("/tbo/" + selected.id);
  if (!isRecord(dot) || !mine(dot) || dot.id !== selected.id || dot.messaging_room_id !== selected.messaging_room_id) throw new Error("Dot ownership changed");
  const id = String(dot.messaging_room_id);
  const path = "/messaging/rooms/" + id;
  const room = await json(path);
  if (room.id !== id || room.aeon_id !== dot.id || room.membership_status !== "active" || !Array.isArray(room.members)) {
    throw new Error("Inactive or mismatched room");
  }
  const humans = room.members.filter(m => isRecord(m) && !m.aeon_id);
  if (humans.length !== 1 || room.members.length !== 2 || !segment(humans[0].account_user_id)
    || [dot, selected].some(entry => entry.owner_account_user_id != null && entry.owner_account_user_id !== humans[0].account_user_id)
    || !room.members.some(m => m.aeon_id === dot.id)) {
    throw new Error("Unexpected room membership");
  }
  return { id, path, viewer: humans[0].account_user_id as string, dot: String(dot.id) };
}

let selected: ReturnType<typeof personalRoom> | undefined;
const current = () => selected ??= personalRoom();

probe("resolves the owner Dot and checks active room membership", async () => { await current(); });

it.runIf(enabled && process.env.LIVE_DOT_SHARED_DM === "1")("opens a viewer DM for an explicitly selected shared Dot", async () => {
  const id = env("MINI_SHARED_DOT_ID");
  if (!segment(id) || !(await catalog()).some(d => d.id === id && d.scope === "shared")) throw new Error("Unknown shared Dot");
  const dm = await json("/messaging/dots/" + id + "/dm", "POST");
  if (!segment(dm.id)) throw new Error("Missing DM");
  const room = await json("/messaging/rooms/" + dm.id);
  if (room.id !== dm.id || room.aeon_id !== id || room.membership_status !== "active") throw new Error("Unexpected DM");
});

async function messages(path: string) {
  const page = await json(path + "/messages?limit=20");
  if (!Array.isArray(page.items)) throw new Error("Missing message page");
  return page.items.filter(isRecord);
}

probe("reads a message page", async () => { await messages((await current()).path); });
probe("reads selected Dot details", async () => {
  const { dot, id } = await current();
  const details = await json("/tbo/" + dot);
  if (details.id !== dot || details.messaging_room_id !== id) throw new Error("Unexpected Dot details");
});
probe("reads Dot automations", async () => {
  const { dot } = await current();
  if (!Array.isArray((await json("/tbo/" + dot + "/automations?limit=100")).items)) throw new Error("Missing automations");
});

probe("opens a presence stream and receives the room lease", async () => {
  const { id, path } = await current();
  const response = await fetchLive(base + path + "/live", { method: "POST", redirect: "error",
    headers: { Authorization: "Bearer " + key(), Accept: "text/event-stream" }, signal: AbortSignal.timeout(20000) });
  const reader = response.body?.getReader();
  if (!response.ok || !reader) throw new Error("Presence HTTP " + response.status);
  try {
    let buffer = "";
    const decoder = new TextDecoder();
    while (buffer.length < 16384) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      for (const line of buffer.split("\n").slice(0, -1)) {
        if (!line.startsWith("data:")) continue;
        const event = parseJson(line.slice(5));
        if (isRecord(event) && event.type === "calpico-room-live-ready" && event.room_id === id && event.subscription_id) return;
      }
    }
    throw new Error("No room lease");
  } finally { await reader.cancel(); }
});

probe("subscribes to messaging and room events without forwarding a Relay key", async () => {
  const { id } = await current();
  const result = await json("/celsius/ws/user");
  if (typeof result.websocket_url !== "string" || !URL.canParse(result.websocket_url)) throw new Error("Missing notification URL");
  const url = new URL(result.websocket_url);
  if (url.protocol !== "wss:" || url.username || url.password || url.port || !/\.(openai\.com|chatgpt\.com)$/.test(url.hostname)) {
    throw new Error("Unrecognized notification origin");
  }
  const socket = await StorySocket.connect(url.href, {});
  try {
    const topics = ["calpico-chatgpt-messaging", "calpico-room-live:" + id];
    socket.sendText(JSON.stringify([{ id: 1, command: { type: "connect", presence: { type: "presence", state: "foreground" } } },
      ...topics.map((topic_id, i) => ({ id: i + 2, command: { type: "subscribe", topic_id } }))]));
    const pending = new Set(topics);
    await socket.waitFor(message => {
      if (message.kind !== "text") return false;
      const frames = parseJson(message.data.toString());
      if (Array.isArray(frames)) for (const frame of frames) pending.delete(frame?.reply?.topic_id);
      return pending.size === 0;
    }, 15000);
  } finally { socket.close(); }
});

it.runIf(writes)("sends a typing heartbeat", async () => {
  await request((await current()).path + "/responding_heartbeat", "POST");
});

it.runIf(writes)("uploads and reads an attachment in the personal room", async () => {
  await uploadAndRead(key(), (await current()).id);
});

it.runIf(writes)("sends one message, adds and removes a reaction and marks it read", async () => {
  const { path, viewer } = await current();
  const request_id = randomUUID();
  const sent = await json(path + "/messages", "POST", {
    request_id, idempotency_token: request_id, content: { text: "Agency Relay 连接测试，无需回复。", attachments: [] }
  }).catch(() => undefined);
  async function readBack() {
    const item = (await messages(path)).find(m => m.request_id === request_id && m.account_user_id === viewer);
    if (!item || !segment(item.id)) throw new Error("Send unconfirmed. Check the room before retrying");
    return item;
  }
  const message = await readBack();
  if (sent?.request_id !== request_id || sent.id !== message.id) {
    console.warn("Send confirmed by message history only");
  }
  const reaction = path + "/messages/" + message.id + "/reactions";
  const own = (m: Record<string, unknown>) => isRecord(m.reactions) && m.reactions[viewer];
  await request(reaction, "POST", { reaction: "👍" });
  try {
    if (own(await readBack()) !== "👍") throw new Error("Reaction missing");
  } finally { await request(reaction, "DELETE"); }
  if (own(await readBack())) throw new Error("Reaction removal unconfirmed");
  if (typeof message.created_at !== "string") throw new Error("Missing timestamp");
  await request(path + "/read", "POST", { last_read_at: message.created_at });
  const room = await json(path);
  if (!(typeof room.last_read_at === "string" && Date.parse(room.last_read_at) >= Date.parse(message.created_at))) {
    throw new Error("Read cursor unconfirmed");
  }
});

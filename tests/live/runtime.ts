import { expect } from "vitest";

const MODEL_ID = /^[A-Za-z0-9._~-]{1,200}$/;

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is missing`);
  }
  return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function assertNoSecret(text: string, secret: string): void {
  if (text.includes(secret)) {
    throw new Error("caller key returned");
  }
}

/** Keep native shape matching, but never attach live values to a failure diff. */
export function assertJsonShape(body: unknown, shape: object): void {
  try {
    expect(body).toMatchObject(shape);
  } catch {
    throw new Error("live JSON contract mismatch");
  }
}

export function providerUrl(value: string): URL {
  try { return new URL(value); }
  catch { throw new Error("provider URL rejected"); }
}

/** External exceptions can retain signed URLs or request data in their causes. */
export async function fetchLive(url: string | URL, init?: RequestInit): Promise<Response> {
  try { return await fetch(url, init); }
  catch { throw new Error("live HTTP transport failed"); }
}

/** Drain all owned cleanup operations and retain the task failure separately. */
export async function withCleanup(task: () => Promise<void>, cleanups: readonly { message: string; run: () => Promise<void> }[]): Promise<void> {
  const failures: unknown[] = [];
  try { await task(); } catch (error) { failures.push(error); }
  for (const cleanup of cleanups) {
    try { await cleanup.run(); }
    catch { failures.push(new Error(cleanup.message)); }
  }
  if (failures.length) throw new AggregateError(failures, "live task or owned cleanup failed");
}

export interface LiveResponse {
  status: number;
  contentType: string;
  text: string;
  bytes: Buffer;
  headers: Headers;
}

export async function call(
  url: string,
  apiKey: string | undefined,
  init: RequestInit = {},
  timeoutMs = 60_000
): Promise<LiveResponse> {
  const headers = new Headers(init.headers);
  if (apiKey) {
    headers.set("Authorization", `Bearer ${apiKey}`);
  }
  const response = await fetchLive(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = bytes.toString("utf8");
  if (apiKey) {
    assertNoSecret(text, apiKey);
  }
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    text,
    bytes,
    headers: response.headers
  };
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("json rejected");
  }
}

export function newestModel(body: unknown, reject: RegExp): string {
  if (!isRecord(body) || !Array.isArray(body.models)) {
    throw new Error("catalog shape rejected");
  }
  const models = body.models.filter(isRecord).flatMap((model) => {
    const id = model.id;
    if (typeof id !== "string" || !MODEL_ID.test(id) || id === "latest" || /latest$/i.test(id) || reject.test(id)) {
      return [];
    }
    const created = typeof model.created === "number" && Number.isFinite(model.created) ? model.created : 0;
    return [{ id, created }];
  });
  const selected = models.sort((left, right) => right.created - left.created || left.id.localeCompare(right.id))[0];
  if (!selected) {
    throw new Error("catalog model missing");
  }
  return selected.id;
}

export async function admin(
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  const secret = requireEnv("ADMIN_SECRET");
  const response = await fetchLive(`https://api.trustedtunnel.app${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json"
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000)
  });
  const text = await response.text();
  assertNoSecret(text, secret);
  return { status: response.status, json: text.length === 0 ? null : parseJson(text) };
}

export async function languageModel(origin: string, key: string): Promise<string> {
  const catalog = await call(`${origin}/v1/language-models`, key);
  expect(catalog.status).toBe(200);
  expect(catalog.contentType.toLowerCase()).toContain("application/json");
  return newestModel(parseJson(catalog.text), /voice|imagine|embedding/i);
}

export function expectTerminal(response: { status: number; contentType: string; text: string }): void {
  expect(response.status).toBe(200);
  expect(response.contentType.toLowerCase()).toContain("application/json");
  // A real provider request that reached a failed or incomplete terminal state
  // is not evidence that the user task completed successfully.
  const body = parseJson(response.text);
  if (!isRecord(body) || body.status !== "completed") {
    throw new Error("provider terminal status is not completed");
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

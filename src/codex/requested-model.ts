import { headerMediaType } from "../records";

const MAX_OBSERVED_BYTES = 256 * 1024;
const MAX_STRING_TOKEN_BYTES = 384;
const PUBLIC_MODEL_ID = /^(?:chat-latest|(?:gpt-(?:4o|\d{1,2}(?:\.\d{1,2})?)(?:-(?:astra|sol|terra|luna|mini|nano|pro|codex(?:-mini|-max)?))?|o[134](?:-mini|-pro)?)(?:-\d{4}-\d{2}-\d{2})?)$/;

function observesModel(headers: Headers): boolean {
  const encoding = headers.get("Content-Encoding")?.trim().toLowerCase();
  return headerMediaType(headers.get("Content-Type")) === "application/json"
    && (!encoding || encoding === "identity");
}

/** Admission needs an unambiguous model. Require the top-level object to close within
 * the existing observation limit, then replay all inspected bytes to the adapter. */
export async function inspectRequestedModel(request: Request): Promise<{
  body: ReadableStream<Uint8Array> | null;
  model: string | null;
}> {
  const { body, headers, signal } = request;
  const length = Number(headers.get("Content-Length"));
  // An upload with no declared length must be able to stream to the provider.
  if (!body || !observesModel(headers) || !Number.isInteger(length) || length <= 0 || length > MAX_OBSERVED_BYTES) {
    return { body, model: null };
  }

  let model: string | null = null;
  const observer = new ModelObserver((value) => { model = value; });
  const reader = body.getReader();
  const prefix: Uint8Array[] = [];
  const abort = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (!observer.finished) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      if (chunk.value.byteLength === 0) continue;
      prefix.push(chunk.value);
      observer.push(chunk.value);
    }
  } catch (error) {
    reader.releaseLock();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }

  let replayed = 0;
  const replay = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (replayed < prefix.length) {
          controller.enqueue(prefix[replayed++]);
          if (replayed === prefix.length) prefix.length = 0;
        } else {
          const chunk = await reader.read();
          if (chunk.done) {
            reader.releaseLock();
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        }
      } catch (error) {
        reader.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    }
  }, { highWaterMark: 0 });
  return { body: replay, model: observer.complete ? model : null };
}

export function observeRequestedModel(
  headers: Headers,
  body: ReadableStream<Uint8Array> | null,
  record: (model: string | null) => void
): ReadableStream<Uint8Array> | null {
  if (!body || !observesModel(headers)) {
    return body;
  }
  const observer = new ModelObserver(record);
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      observer.push(chunk);
      controller.enqueue(chunk);
    }
  }));
}

/** Scan only top-level JSON structure. Only property names and the model token need storage. */
class ModelObserver {
  private remaining = MAX_OBSERVED_BYTES;
  complete = false;

  get finished(): boolean {
    return this.remaining <= 0;
  }
  private depth = 0;
  private last = "";
  private keyIsModel = false;
  private sawModel = false;
  private quoted = false;
  private escaped = false;
  private capture: "key" | "model" | null = null;
  private token = "";

  constructor(private readonly record: (model: string | null) => void) {}

  push(chunk: Uint8Array): void {
    for (let index = 0; index < chunk.length && this.remaining > 0; index++, this.remaining--) {
      this.read(String.fromCharCode(chunk[index]));
    }
  }

  private read(char: string): void {
    if (this.quoted) {
      this.readString(char);
      return;
    }
    if (char === " " || char === "\n" || char === "\r" || char === "\t") return;
    if (this.depth === 0 && char !== "{") {
      this.remaining = 0;
      return;
    }

    if (char === '"') {
      const topLevel = this.depth === 1;
      const key = topLevel && (this.last === "{" || this.last === ",");
      const model = topLevel && this.last === ":" && this.keyIsModel;
      this.capture = key ? "key" : model ? "model" : null;
      this.token = this.capture ? '"' : "";
      this.quoted = true;
      if (topLevel) this.last = '"';
      return;
    }

    if (this.depth === 1) {
      if (char === ":" && this.keyIsModel) {
        if (this.sawModel) {
          this.record(null);
          this.remaining = 0;
          return;
        }
        this.sawModel = true;
      }
      this.last = char;
    }
    if (char === "{" || char === "[") {
      if (this.depth === 0) this.last = "{";
      this.depth++;
    } else if (char === "}" || char === "]") {
      this.depth--;
      if (this.depth === 0) {
        this.complete = char === "}";
        this.remaining = 0;
      }
    }
  }

  private readString(char: string): void {
    if (this.capture) {
      if (this.token.length < MAX_STRING_TOKEN_BYTES) {
        this.token += char;
      } else {
        if (this.capture === "key") this.keyIsModel = false;
        this.capture = null;
        this.token = "";
      }
    }
    if (this.escaped) {
      this.escaped = false;
    } else if (char === "\\") {
      this.escaped = true;
    } else if (char === '"') {
      this.quoted = false;
      if (this.capture) this.finishToken();
    }
  }

  private finishToken(): void {
    let value: unknown;
    try {
      value = JSON.parse(this.token);
    } catch {
      value = null;
    }
    if (this.capture === "key") {
      this.keyIsModel = value === "model";
    } else if (typeof value === "string" && PUBLIC_MODEL_ID.test(value)) {
      this.record(value);
    }
    this.capture = null;
    this.token = "";
  }
}

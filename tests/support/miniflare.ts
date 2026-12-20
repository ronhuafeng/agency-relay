import {readFileSync, readdirSync} from "node:fs";
import {createRequire} from "node:module";
import {unstable_splitSqlQuery} from "wrangler";

// Miniflare is resolved through Wrangler and has no types here, as at every call site before.
const miniflare: any = createRequire(import.meta.resolve("wrangler/package.json"))("miniflare");

/**
 * Miniflare hands back a new Response around undici's body stream and drops undici's own
 * response. undici cancels a stream nobody has touched once that dropped response is garbage
 * collected, so a test that holds a response while it does other work loses the body at an
 * arbitrary collection ("Body has already been read"). Taking the reader at once keeps the
 * stream; bytes still move only when the test reads them, and cancelling still reaches the Worker.
 */
function ownBody(response: Response): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const {done, value} = await reader.read();
      if (done) controller.close(); else controller.enqueue(value);
    },
    cancel: reason => reader.cancel(reason)
  }, {highWaterMark: 0});
  return new miniflare.Response(body, response);
}

/** The Worker runtime every Miniflare-backed test uses. */
export function createMiniflare(options: Record<string, unknown>): any {
  const runtime = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions(options));
  const dispatch: (...input: unknown[]) => Promise<Response> = runtime.dispatchFetch;
  runtime.dispatchFetch = async (...input: unknown[]) => ownBody(await dispatch(...input));
  return runtime;
}

/** Builds the schema in a Miniflare D1 database from migrations/, as the SQLite test adapter does. */
export async function applyMigrations(db: D1Database): Promise<void> {
  const directory = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(directory).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()) {
    const sql = readFileSync(new URL(file, directory), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
  }
}

import { build } from "esbuild";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { createTestD1, type TestD1 } from "./sqlite-d1";

/**
 * Two operations racing over one SQLite file, each on its own connection in its own worker.
 *
 * The holder stops at the first statement that starts with `holdAt` and reports `held` with
 * whether its connection is inside a write transaction at that point. The contender reports
 * `contending` just before it starts a write (a batch's BEGIN IMMEDIATE or a single write), so
 * once it has, releasing the holder makes the contender's write wait for the holder's commit.
 * Every barrier is an event; nothing in the race sleeps or measures time.
 */

export interface RaceWorker<T> {
  /** The holder reached `holdAt`; `inTransaction` says whether it holds the write lock there. */
  readonly held: Promise<{ inTransaction: boolean; value: unknown }>;
  /** The worker is about to start its first write. */
  readonly contending: Promise<void>;
  /** The operation's own report. */
  readonly result: Promise<T>;
  release(): void;
  stop(): Promise<void>;
}

/** Starts `module` (a worker built on `raceDatabase`) in a worker thread. */
export function startRaceWorker<T>(
  module: URL,
  data: Record<string, unknown>,
  barrier: { holdAt?: string } = {}
): RaceWorker<T> {
  let running: Worker | undefined;
  const started = bundled(module).then((entry) => {
    running = new Worker(entry, { workerData: { ...data, holdAt: barrier.holdAt } });
    return running;
  });
  const ended = started.then((worker) => new Promise<never>((_resolve, reject) => {
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Race worker exited ${code} before reporting`)));
  }));
  const message = (type: RaceMessage["type"]) => Promise.race([
    started.then((worker) => new Promise<RaceMessage>((resolve) => {
      const listen = (value: RaceMessage) => {
        if (value.type !== type) return;
        worker.off("message", listen);
        resolve(value);
      };
      worker.on("message", listen);
    })),
    ended
  ]);
  const held = message("held").then(({ inTransaction, value }) => ({ inTransaction: inTransaction === true, value }));
  const contending = message("contending").then(() => undefined);
  const result = message("result").then(({ value }) => value as T);
  for (const promise of [ended, held, contending, result]) promise.catch(() => undefined);
  return {
    held,
    contending,
    result,
    // Post at once: the caller's next SQL call blocks this thread inside SQLite's busy wait, so a
    // release deferred to a promise callback would reach the holder only after that wait gave up.
    release: () => {
      if (running) running.postMessage("release");
      else void started.then((worker) => worker.postMessage("release"));
    },
    stop: async () => { await (await started).terminate(); }
  };
}

const bundles = new Map<string, Promise<string>>();
let bundleDirectory: string | undefined;

/**
 * Workers load an esbuild bundle of their module, the way the Worker build compiles the source
 * (automatic JSX runtime, production React). Packages stay external, so the bundle lives under
 * the checkout's ignored tmp/ where node_modules resolves; it is removed when the process exits.
 */
function bundled(module: URL): Promise<string> {
  let entry = bundles.get(module.href);
  if (entry === undefined) {
    if (bundleDirectory === undefined) {
      mkdirSync("tmp", { recursive: true });
      const directory = mkdtempSync(join(process.cwd(), "tmp/race-workers-"));
      bundleDirectory = directory;
      process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
    }
    const outfile = join(bundleDirectory, `${bundles.size}-${basename(fileURLToPath(module), ".ts")}.mjs`);
    entry = build({
      entryPoints: [fileURLToPath(module)], outfile,
      bundle: true, platform: "node", format: "esm", packages: "external",
      jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent"
    }).then(() => outfile);
    bundles.set(module.href, entry);
  }
  return entry;
}

/**
 * Holds `holder` inside its write transaction until the contender it then starts is about to
 * write, releases it and returns both reports, holder first. Both workers stop when the test ends.
 */
export async function race<T>(holder: RaceWorker<T>, contender: () => RaceWorker<T>): Promise<[T, T]> {
  // The worker side of this module runs outside Vitest, so only the parent side loads it.
  const { expect, onTestFinished } = await import("vitest");
  onTestFinished(() => holder.stop());
  expect((await holder.held).inTransaction).toBe(true);
  const second = contender();
  onTestFinished(() => second.stop());
  await second.contending;
  holder.release();
  return Promise.all([holder.result, second.result]);
}

interface RaceMessage {
  type: "held" | "contending" | "result";
  inTransaction?: boolean;
  value?: unknown;
}

/**
 * The worker side: opens the shared file and installs the barrier. `onHold` may read the
 * holder's own uncommitted state; its value travels with `held`.
 */
export function raceDatabase<T extends Record<string, unknown>>(
  options: { onHold?: (db: TestD1) => unknown } = {}
): { db: TestD1; data: T & { file: string }; report(value: unknown): void } {
  const data = workerData as T & { file: string; holdAt?: string };
  let holding = data.holdAt !== undefined;
  let contending = false;
  const contend = () => {
    if (contending) return;
    contending = true;
    parentPort?.postMessage({ type: "contending" });
  };
  const db: TestD1 = createTestD1({
    file: data.file,
    migrations: "none",
    timeout: 8_000,
    onBatch: contend,
    beforeRun: async (sql) => {
      contend();
      if (!holding || !normalized(sql).startsWith(data.holdAt!)) return;
      holding = false;
      const released = once(parentPort!, "message");
      parentPort?.postMessage({ type: "held", inTransaction: db.sqlite.isTransaction, value: options.onHold?.(db) });
      const timeout = setTimeout(() => parentPort?.emit("error", new Error("Race hold was never released")), 10_000);
      try { await released; } finally { clearTimeout(timeout); }
    }
  });
  return { db, data, report: (value) => parentPort?.postMessage({ type: "result", value }) };
}

function normalized(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

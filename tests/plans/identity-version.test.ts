import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/errors";
import { handleScheduled } from "../../src/router";
import type { AppDependencies } from "../../src/types";
import {
  adoptIdentityVersions,
  IDENTITY_VERSION_CRON,
  requireFallbackIdentityVersion
} from "../../src/plans/identity-version";
import { seedIdentityVersions, TEST_IDENTITY_VERSION } from "../support/identity-version";
import { scheduledCrons } from "../support/scheduled-crons";
import { createTestD1 } from "../support/sqlite-d1";

function env(db: ReturnType<typeof createTestD1>["binding"]): Env {
  return { DB: db } as Env;
}

describe("upstream identity version", () => {
  it("reads one stored version for an incomplete bundle and does not read D1 when no fallback is needed", async () => {
    const nativeDb = createTestD1({
      onPrepare(sql) {
        if (sql.includes("upstream_identity_version")) throw new Error("native identity read D1");
      }
    });
    const nativeRequest = new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers: {
        Originator: "codex_cli_rs",
        "User-Agent": "codex_cli_rs/0.149.0 (Linux 6.6; x86_64) unknown"
      }
    });
    await expect(requireFallbackIdentityVersion(
      env(nativeDb.binding),
      "codex_cli",
      nativeRequest
    )).resolves.toBeNull();
    const noneRequest = new Request("https://xai.trustedtunnel.app/v1/models");
    await expect(requireFallbackIdentityVersion(
      env(nativeDb.binding),
      "none",
      noneRequest
    )).resolves.toBeNull();
    nativeDb.close();

    const empty = createTestD1();
    const incomplete = new Request("https://api.trustedtunnel.app/v1/models");
    await expect(requireFallbackIdentityVersion(
      env(empty.binding),
      "codex_cli",
      incomplete
    )).rejects.toMatchObject({
      status: 503,
      code: "upstream_identity_unavailable"
    } satisfies Partial<HttpError>);
    empty.close();

    const stored = createTestD1();
    seedIdentityVersions(stored.sqlite);
    await expect(requireFallbackIdentityVersion(
      env(stored.binding),
      "codex_cli",
      incomplete
    )).resolves.toBe(TEST_IDENTITY_VERSION);
    stored.sqlite.prepare(
      "UPDATE upstream_identity_version SET version = 'not-a-version' WHERE identity = 'codex_cli'"
    ).run();
    await expect(requireFallbackIdentityVersion(
      env(stored.binding),
      "codex_cli",
      incomplete
    )).rejects.toMatchObject({
      status: 503,
      code: "upstream_identity_unavailable"
    } satisfies Partial<HttpError>);
    stored.close();
  });

  it("adopts a new stable version, reports an unchanged one, and keeps the row when a read fails", async () => {
    const db = createTestD1();
    seedIdentityVersions(db.sqlite, "1.0.0");
    const stored = () => db.sqlite.prepare(
      "SELECT identity, version FROM upstream_identity_version ORDER BY identity"
    ).all();
    const channels = (codex: () => Response, grok: () => Response): AppDependencies["fetch"] => async (input) =>
      String(input).includes("api.github.com") ? codex() : grok();
    const release = (tag: string, prerelease = false) => () => Response.json({ draft: false, prerelease, tag_name: tag });
    const fetchOk = channels(release("rust-v9.8.7"), () => new Response("4.5.6\n"));
    await expect(adoptIdentityVersions(env(db.binding), fetchOk)).resolves.toEqual({
      codex_cli: { result: "adopted" },
      grok_build: { result: "adopted" }
    });
    const adopted = [
      { identity: "codex_cli", version: "9.8.7" },
      { identity: "grok_build", version: "4.5.6" }
    ];
    expect(stored()).toEqual(adopted);
    await expect(adoptIdentityVersions(env(db.binding), fetchOk)).resolves.toEqual({
      codex_cli: { result: "unchanged" },
      grok_build: { result: "unchanged" }
    });

    const invalid = channels(release("rust-v9.9.0", true), () => new Response("not-a-version"));
    await expect(adoptIdentityVersions(env(db.binding), invalid)).resolves.toEqual({
      codex_cli: { result: "read_failed", kind: "invalid_response" },
      grok_build: { result: "read_failed", kind: "invalid_response" }
    });
    const unreachable = channels(() => new Response("rate limited", { status: 403 }), () => { throw new TypeError("network"); });
    await expect(adoptIdentityVersions(env(db.binding), unreachable)).resolves.toEqual({
      codex_cli: { result: "read_failed", kind: "http_error", status: 403 },
      grok_build: { result: "read_failed", kind: "fetch_failed" }
    });
    const malformed = channels(() => new Response("<html>", { headers: { "Content-Type": "application/json" } }), () => new Response("4.5.6"));
    await expect(adoptIdentityVersions(env(db.binding), malformed)).resolves.toEqual({
      codex_cli: { result: "read_failed", kind: "invalid_response" },
      grok_build: { result: "unchanged" }
    });
    expect(stored()).toEqual(adopted);
    db.close();
  });

  it("runs identity adoption on the hourly cron without retention cleanup", async () => {
    const crons = scheduledCrons();
    expect(crons.filter((cron) => cron === IDENTITY_VERSION_CRON)).toEqual([IDENTITY_VERSION_CRON]);
    expect(crons.filter((cron) => cron !== IDENTITY_VERSION_CRON)).toHaveLength(1);

    const db = createTestD1();
    seedIdentityVersions(db.sqlite);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const promises: Promise<unknown>[] = [];
    try {
      handleScheduled({
        cron: IDENTITY_VERSION_CRON,
        scheduledTime: Date.parse("2026-09-29T03:17:00.000Z"),
        noRetry() {}
      } as unknown as ScheduledController, env(db.binding), {
        waitUntil(promise) {
          promises.push(promise);
        }
      }, {
        fetch: async () => new Response("nope", { status: 503 }),
        now: () => new Date("2026-09-29T03:17:00.000Z")
      });
      await Promise.all(promises);
      // Both channels answer 503: the run reports each read failure at error level.
      expect(logSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toMatchObject({
        trigger: "scheduled_identity_version_failed",
        channels: {
          codex_cli: { result: "read_failed", kind: "http_error", status: 503 },
          grok_build: { result: "read_failed", kind: "http_error", status: 503 }
        }
      });
      expect(db.sqlite.prepare(
        "SELECT version FROM upstream_identity_version WHERE identity = 'grok_build'"
      ).get()).toEqual({ version: TEST_IDENTITY_VERSION });
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      db.close();
    }
  });
});

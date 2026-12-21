import { expect, it } from "vitest";
import { errorKind } from "../../src/errors";

// Messages as Cloudflare's D1 error list documents them (prefixed as Workers delivers them),
// plus SQLite and runtime shapes. The kind is the only part of an exception a log may carry.
it.each([
  ["D1_ERROR: D1 DB is overloaded. Too many requests queued.", "d1_overloaded"],
  ["D1_ERROR: D1 DB is overloaded. Requests queued for too long.", "d1_overloaded"],
  ["D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window", "d1_resource_limit"],
  ["D1_ERROR: D1 DB exceeded its CPU time limit and was reset.", "d1_resource_limit"],
  ["D1_ERROR: D1 DB's isolate exceeded its memory limit and was reset.", "d1_resource_limit"],
  ["D1_ERROR: D1 DB reset because its code was updated.", "d1_storage_reset"],
  ["D1_ERROR: Internal error while starting up D1 DB storage caused object to be reset.", "d1_storage_reset"],
  ["D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset.", "d1_storage_reset"],
  ["D1_ERROR: Cannot resolve D1 DB due to transient issue on remote node.", "d1_storage_reset"],
  ["D1_ERROR: Network connection lost.", "connection_lost"],
  ["D1_ERROR: no such table: request_audit: SQLITE_ERROR", "d1_schema"],
  ["D1_COLUMN_NOTFOUND: Column not found (missing)", "d1_schema"],
  ["D1_ERROR: UNIQUE constraint failed: api_keys.id: SQLITE_CONSTRAINT", "sqlite_constraint"],
  ["D1_ERROR: database is locked: SQLITE_BUSY", "sqlite_busy"],
  ["D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'", "d1_error"],
  ["Durable Object is overloaded. Too many requests queued.", "durable_object_error"],
  ["The operation timed out.", "timeout"],
  ["arbitrary failure", "unknown"]
] as const)("%s → %s", (message, kind) => {
  expect(errorKind(new Error(message))).toBe(kind);
});

it("reads a detail D1 carried on the cause and the runtime's own error types", () => {
  expect(errorKind(new Error("D1_ERROR", {cause: new Error("D1 DB is overloaded. Too many requests queued.")}))).toBe("d1_overloaded");
  expect(errorKind(Object.assign(new Error("Internal error"), {overloaded: true}))).toBe("durable_object_error");
  expect(errorKind(new TypeError("Cannot read properties of undefined"))).toBe("program_error");
  expect(errorKind("D1 DB is overloaded. Too many requests queued.")).toBe("unknown");
});

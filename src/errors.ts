export class HttpError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code?: string;
  readonly headers?: Headers;
  readonly body?: unknown;

  constructor(status: number, message: string, type = "invalid_request_error", code?: string, options: { headers?: Headers; body?: unknown } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.type = type;
    this.code = code;
    this.headers = options.headers;
    this.body = options.body;
  }
}

export function userInactive(): HttpError {
  return new HttpError(403, "User is not active", "authentication_error", "user_inactive");
}

export function keyNotActive(): HttpError {
  return new HttpError(409, "Only an active key can be replaced", "invalid_request_error", "key_not_active");
}

export function jsonObjectRequired(): HttpError {
  return new HttpError(400, "JSON object required", "invalid_request_error", "invalid_json");
}

export function userNotFound(): HttpError {
  return new HttpError(404, "User not found", "invalid_request_error", "user_not_found");
}

export function serviceNotFound(): HttpError {
  return new HttpError(404, "Service not found", "invalid_request_error", "service_not_found");
}

export function keyNotFound(): HttpError {
  return new HttpError(404, "API key not found", "invalid_request_error", "key_not_found");
}

export function credentialNotFound(): HttpError {
  return new HttpError(404, "Credential not found", "invalid_request_error", "credential_not_found");
}

export function adminRouteNotFound(): HttpError {
  return new HttpError(404, "Admin route not found", "invalid_request_error", "not_found");
}

export function methodNotAllowed(): HttpError {
  return new HttpError(405, "Method not allowed", "invalid_request_error", "method_not_allowed");
}

export function emailConflict(): HttpError {
  return new HttpError(409, "That email already belongs to another account.", "invalid_request_error", "email_conflict");
}

export function adminRequired(): HttpError {
  return new HttpError(403, "Admin authentication required", "authentication_error", "admin_required");
}

export function adminAuthRequired(): HttpError {
  return new HttpError(403, "Admin authentication required", "authentication_error", "admin_auth_required");
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function errorResponse(error: unknown, requestId?: string): Response {
  const httpError = normalizeError(error);
  const rid = requestId ?? crypto.randomUUID();
  const headers = new Headers(httpError.headers);
  if (!headers.has("x-request-id")) {
    headers.set("x-request-id", rid);
  }
  if (httpError.body !== undefined) {
    return jsonResponse(httpError.body, { status: httpError.status, headers });
  }
  const body: ErrorBody = {
    error: {
      message: httpError.message,
      type: httpError.type,
      code: httpError.code,
      request_id: rid
    }
  };
  return jsonResponse(body, { status: httpError.status, headers });
}

const PUBLIC_INTERNAL_MESSAGE = "An internal error occurred";
const PUBLIC_INTERNAL_CODE = "internal_error";

/** With a reference, the response names the Relay-issued ID of the event that recorded the failure. */
export function publicInternalError(reference?: string): HttpError {
  return new HttpError(500, PUBLIC_INTERNAL_MESSAGE, "server_error", PUBLIC_INTERNAL_CODE,
    reference ? { headers: new Headers({ "x-relay-error-id": reference }) } : {});
}

export function routeNotFound(): HttpError {
  return new HttpError(404, "Route not found", "invalid_request_error", "not_found");
}

export function invalidConsoleReturn(): HttpError {
  return new HttpError(400, "Invalid console return target", "invalid_request_error", "invalid_console_return");
}

export function invalidApiKey(): HttpError {
  return new HttpError(401, "Invalid API key", "authentication_error", "invalid_api_key");
}

export function requiredTrimmedString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `${field} is required`, "invalid_request_error", `missing_${field}`);
  }
  return value.trim();
}

/** The allowlisted class of an unexpected error. Never the message: bound values,
 * SQL fragments and caller input can all appear in exception text. */
export type ErrorKind =
  | "d1_overloaded" | "d1_resource_limit" | "d1_storage_reset" | "connection_lost" | "d1_schema"
  | "sqlite_constraint" | "sqlite_busy" | "d1_error" | "durable_object_error" | "timeout" | "program_error" | "unknown";

// Message shapes from Cloudflare's D1 error list (developers.cloudflare.com/d1/observability/debug-d1/).
// D1 runs inside a Durable Object, so D1 messages are matched before the generic Durable Object ones.
const ERROR_KINDS: ReadonlyArray<readonly [ErrorKind, RegExp]> = [
  ["d1_resource_limit", /Too many resources consumed|exceeded its (?:memory|CPU time) limit|maximum response size limit|Exceeded maximum DB size|exceeded D1's/iu],
  ["d1_overloaded", /\bD1 DB is overloaded\b/iu],
  ["d1_storage_reset", /caused object to be reset|reset because its code was updated|transient issue on remote node|Replica disconnected from primary/iu],
  ["connection_lost", /\bNetwork connection lost\b/iu],
  ["d1_schema", /\bno such (?:table|column)\b|\bD1_COLUMN_NOTFOUND\b|\bhas no column named\b/iu],
  ["sqlite_constraint", /\bSQLITE_CONSTRAINT\b|\bconstraint failed\b/iu],
  ["sqlite_busy", /\bSQLITE_BUSY\b|\bdatabase is locked\b/iu],
  ["d1_error", /\bD1_(?:ERROR|EXEC_ERROR|TYPE_ERROR)\b|\bSQLITE_[A-Z]+\b/u],
  ["durable_object_error", /\bDurable Object\b/iu],
  ["timeout", /\btimed? ?out\b/iu]
];

export function errorKind(error: unknown): ErrorKind {
  if (!(error instanceof Error)) return "unknown";
  const message = error.message + (error.cause instanceof Error ? " " + error.cause.message : "");
  for (const [kind, pattern] of ERROR_KINDS) if (pattern.test(message)) return kind;
  // Workers marks platform errors with these properties when the message is generic.
  const flags = error as Error & { overloaded?: unknown; remote?: unknown; retryable?: unknown };
  if (flags.overloaded === true || flags.remote === true || flags.retryable === true) return "durable_object_error";
  if (error.name === "TimeoutError") return "timeout";
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) return "program_error";
  return "unknown";
}

/** The public form of any failure. An unexpected one is logged here once, under the error ID it then carries. */
export function normalizeError(error: unknown): HttpError {
  if (error instanceof HttpError) {
    return error;
  }
  // The client request ID and exception fields can both contain caller input.
  // Only this Relay-issued ID links the failure response to the server event.
  const reference = crypto.randomUUID();
  console.error(JSON.stringify({
    event: "internal_error_redacted", category: PUBLIC_INTERNAL_CODE,
    stage: "request_dispatch", error_id: reference, error_kind: errorKind(error)
  }));
  return new HttpError(500, PUBLIC_INTERNAL_MESSAGE, "server_error", PUBLIC_INTERNAL_CODE, {
    headers: new Headers({ "x-relay-error-id": reference })
  });
}

interface ErrorBody {
  error: {
    message: string;
    type: string;
    code?: string;
    request_id?: string;
  };
}

import { HttpError } from "../errors";

const SAFE_READS = new Set(["GET", "HEAD"]);

/** The console's own page sent this request. The trusted origin is the configured dashboard host, not a forwarded host. */
export function isConsoleOrigin(request: Request, env: Env, url: URL): boolean {
  const host = env.CONSOLE_HOST;
  return url.hostname === host && request.headers.get("Origin") === `https://${host}` && request.headers.get("Sec-Fetch-Site") !== "cross-site";
}

/** One browser-write boundary for every console-session mutation. */
export function assertConsoleBrowserWrite(request: Request, env: Env, url: URL): void {
  if (!SAFE_READS.has(request.method) && !isConsoleOrigin(request, env, url)) {
    throw new HttpError(403, "Admin authentication required", "authentication_error", "browser_write_rejected");
  }
}

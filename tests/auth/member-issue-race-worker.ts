import { handleRequest } from "../../src/router";
import { raceDatabase } from "../support/race";

const { db, data, report } = raceDatabase<{ token: string; path: string; body: Record<string, string> }>();
const env = {
  DB: db.binding,
  ADMIN_DASHBOARD_HOST: "admin.example.test",
  CONSOLE_EMAIL_DOMAIN: "example.com",
  API_KEY_HASH_PEPPER: "synthetic-race-pepper",
  TOKEN_AUTHORITY: {
    idFromName: (name: string) => name,
    get: () => ({ fresh: async () => ({ ok: true, value: { access_token: "synthetic-never-sent" } }) })
  }
} as unknown as Env;
try {
  const response = await handleRequest(new Request(`https://admin.example.test${data.path}`, {
    method: "POST",
    headers: {
      Cookie: `__Host-agency-console=${data.token}`,
      Origin: "https://admin.example.test",
      Accept: "text/html",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(data.body)
  }), env, { waitUntil: () => {} } as unknown as ExecutionContext, {
    now: () => new Date("2026-10-02T00:00:00.000Z"),
    fetch: async () => { throw Error("provider forbidden"); }
  });
  const html = await response.text();
  report({
    status: response.status,
    oneTime: html.includes('data-one-time-key="true"'),
    acknowledged: html.includes('data-member-result="confirmed"')
  });
} finally {
  db.close();
}

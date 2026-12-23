import { expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { handleRequest } from "../../src/router";
import { consoleCookie, makeFixture, seedDashboardAdmin } from "../router/fixture";
import type { ReadFailure } from "../support/sqlite-d1";

it("retains a native quota commit acknowledgement through a following read failure and recovers with GET", async () => {
  // The commit itself reads the defaults. Reads of them fail from the committed batch's audit rows on.
  let failure: ReadFailure | undefined;
  const fixture = makeFixture({ beforeRun: sql => {
    if (!failure && sql.includes("INSERT INTO control_changes")) failure = fixture.db.failReads("organization_surface_credit_defaults");
  } });
  seedDashboardAdmin(fixture);
  const cookie = `__Host-agency-console=${await consoleCookie(fixture, "operator@example.com")}`;
  const open = (url: string) => handleRequest(new Request(new URL(url, "https://admin.example.test"), {
    headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate", Cookie: cookie }
  }), fixture.env, fixture.ctx, fixture.deps);
  const post = await handleRequest(new Request("https://admin.example.test/admin/ui/credit-defaults", {
    method: "POST",
    headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate", Origin: "https://admin.example.test", Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ confirm: "1", codex: "129", grok: "1000000", xai: "1000000", expected_codex: "1000000", expected_grok: "1000000", expected_xai: "1000000" })
  }), fixture.env, fixture.ctx, fixture.deps);
  const visible = post.status === 303 ? await open(post.headers.get("location")!) : post;
  failure?.restore();
  const saved = await fixture.env.DB.prepare("SELECT monthly_allowance FROM organization_surface_credit_defaults WHERE surface_grant = 'surface:codex'").first<{ monthly_allowance: number }>();
  expect(saved?.monthly_allowance).toBe(129);
  expect(visible.status).toBe(503);
  expect(failure?.fired).toBeGreaterThan(0);
  const document = new JSDOM(await visible.text()).window.document;
  expect(Boolean(document.querySelector('[data-mutation-flash="credit_default"]')), "Committed native write remains explicitly acknowledged").toBe(true);
  expect(Boolean(document.querySelector('[data-dashboard-unavailable]'))).toBe(true);
  expect(document.querySelector('[data-mutation-flash="credit_default"]')?.textContent).toContain("每月 129 credits");
  const recovery = document.querySelector<HTMLAnchorElement>('[data-quota-confirmed-read]');
  expect(recovery?.getAttribute("href")).toBe("/admin?view=people&tab=defaults");
  expect(post.headers.get("location")).toBeNull();
  const fresh = await open(recovery!.getAttribute("href")!);
  expect(fresh.status).toBe(200);
  const page = new JSDOM(await fresh.text()).window.document;
  expect(page.querySelector<HTMLInputElement>('[data-quota-default="codex"] input[name="codex"]')?.value).toBe("129");
  const audits = await fixture.env.DB.prepare("SELECT COUNT(*) AS count FROM control_changes WHERE action = 'credit_default.set' AND result = 'ok'").first<{ count: number }>();
  // Only the service whose cap changed is recorded.
  expect(audits?.count).toBe(1);
});

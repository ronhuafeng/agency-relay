import { expect, it, onTestFinished } from "vitest";
import { createTestD1 } from "../support/sqlite-d1";
import { commitProviderAttemptAccounting } from "../../src/usage/accounting";
import { cleanupRequestAudit, queryMediaUsageSummary, queryUsageSummary } from "../../src/usage/queries";
import { createVideoJob, observeVideoJob, recordImageMediaUsage, recordUntrackedVideoStart } from "../../src/grok/media-store";

const date = new Date("2026-12-10T23:45:00Z");
const tomorrow = new Date("2026-12-11T00:05:00Z");
const today = { mode: "day", day: "2026-12-10", byUpstream: true, limit: 100 } as const;

function database() {
  const { sqlite, binding, close } = createTestD1();
  onTestFinished(close);
  sqlite.exec(`
    INSERT INTO users (id, role, status, login_capable, account_kind, display_name, created_at, updated_at)
      VALUES ('user-a', 'user', 'active', 0, 'service', 'Nightly build', 't', 't');
    INSERT INTO credentials (id, kind, label, status, created_at, updated_at, capability_source) VALUES
      ('conn-1', 'shared', 'Work', 'active', 't', 't', 'chatgpt'), ('conn-2', 'shared', 'Work', 'active', 't', 't', 'chatgpt'),
      ('personal-id', 'personal', 'Private label', 'active', 't', 't', 'chatgpt');
    INSERT INTO credentials (id, capability_source, environment, label, status, created_at, updated_at)
      VALUES ('sub-1', 'grok', 'production', 'Studio A', 'active', 't', 't'),
             ('sub-2', 'grok', 'production', 'Studio B', 'active', 't', 't');
  `);
  return { sqlite, env: { DB: binding } as Env };
}

it("splits a service's daily model by execution identity without changing the original API or revealing a personal account", async () => {
  const {env, sqlite} = database();
  const record = (id: string, connection: string, tokens: number | null) =>
    commitProviderAttemptAccounting(env, {
      user_id: "user-a", audit_id: id, status: tokens == null ? "error" : "ok",
      plan_id: "codex.responses", usage_observer: "responses",
      credential_id: connection, upstream_status: tokens == null ? 500 : 200,
      terminal_event: tokens == null ? null : "response.completed",
      usage_capture: {model: "gpt-5.5", response_id: null, usage: tokens == null ? null : {
        input_tokens: tokens, output_tokens: 0, total_tokens: tokens, cached_input_tokens: 0,
        reasoning_tokens: 0, provider_cost_usd_ticks: null
      }}
    }, date);
  await record("r1", "conn-1", 20);
  await record("r2", "conn-2", 9);
  await record("r3", "conn-1", null);
  await record("r4", "personal-id", 2);
  await cleanupRequestAudit(env, tomorrow.toISOString());
  sqlite.exec("UPDATE users SET display_name = 'Release bot' WHERE id = 'user-a'");
  const original = await queryUsageSummary(env, {...today, byUpstream: false});
  expect(original.rows).toHaveLength(1);
  expect(original.rows[0]).not.toHaveProperty("upstream_id");
  const split = await queryUsageSummary(env, {...today, q: "release"});
  expect(split.totals).toEqual(original.totals);
  expect(split.totals).toMatchObject({requests: 4, total_tokens: 31, token_measurements: 3});
  expect(split.rows).toMatchObject([
    {account_kind: "service", display_name: "Release bot", upstream_id: "conn-1", upstream_label: "Work",
      requests: 2, total_tokens: 20, error_requests: 1, confirmed_completions: 1, api_equivalent_measurements: 1},
    {upstream_id: "conn-2", upstream_label: "Work", requests: 1, total_tokens: 9},
    {upstream_id: null, upstream_label: null, requests: 1, total_tokens: 2}
  ]);
  expect(JSON.stringify(split)).not.toMatch(/personal-id|Private label/);
  expect((await queryUsageSummary(env, {...today, limit: 1})).totals).toEqual(original.totals);
});

it("keeps image outcomes separate and attributes each video terminal once to its start connection across UTC days", async () => {
  const { env } = database();
  const image = {user_id: "user-a", plan_id: "xai.production.images_generations", capability: "image_generation"} as const;
  await recordImageMediaUsage(env, {...image, upstream_id: "sub-1", status: "ok", outputs: 3, provider_cost_usd_ticks: 17}, date);
  await recordImageMediaUsage(env, {...image, upstream_id: "sub-2", status: "error", outputs: null, provider_cost_usd_ticks: null}, date);
  const video = {user_id: "user-a", plan_id: "grok.production.videos_generations", capability: "video_generation"} as const;
  await createVideoJob(env, {...video, upstream_id: "sub-2", request_id_hash: "v1"}, date);
  await recordUntrackedVideoStart(env, {...video, upstream_id: "sub-1"}, date);
  const observed = {user_id: "user-a", request_id_hash: "v1", status: "done", outputs: 1, video_seconds: 2.5, provider_cost_usd_ticks: 7} as const;
  expect(await observeVideoJob(env, observed, tomorrow)).toBe(true);
  expect(await observeVideoJob(env, {...observed, video_seconds: 57}, tomorrow)).toBe(false);
  const start = await queryMediaUsageSummary(env, {...today, q: "nightly"});
  expect(start.rows).toHaveLength(4);
  expect(start.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({upstream_label: "Studio A", outputs: 3, provider_cost_usd_ticks: 17, display_name: "Nightly build"}),
    expect.objectContaining({upstream_label: "Studio B", failed_jobs: 1, output_measurements: 0}),
    expect.objectContaining({upstream_id: "sub-1", capability: "video_generation", started_jobs: 1, completed_jobs: 0}),
    expect.objectContaining({upstream_id: "sub-2", capability: "video_generation", started_jobs: 1, completed_jobs: 0})
  ]));
  const finish = await queryMediaUsageSummary(env, {...today, day: "2026-12-11"});
  expect(finish.rows).toMatchObject([{upstream_id: "sub-2", started_jobs: 0, completed_jobs: 1, video_seconds: 2.5, provider_cost_usd_ticks: 7}]);
});

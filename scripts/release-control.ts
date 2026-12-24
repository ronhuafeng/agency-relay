import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as consoleClient from "../src/console/generated/console-client";
import * as consoleStyles from "../src/console/generated/console-styles";
import { CODEX_API_HOSTNAME } from "../src/plans/execution-plans";

interface Binding { name: string; type: string; text?: string; id?: string; namespace_id?: string; class_name?: string; service_id?: string }
interface Runtime { compatibility_date: string; compatibility_flags: string[] }
interface Version { id: string; annotations: Record<string, string>; resources: { bindings: Binding[]; script_runtime: Runtime } }
interface Deployment { id: string; versions: { version_id: string; percentage: number }[] }
interface Config {
  name: string; compatibility_date: string; compatibility_flags: string[];
  vars: Record<string, string>; secrets: { required: string[] };
  d1_databases: { binding: string; database_id: string }[];
  durable_objects: { bindings: { name: string; class_name: string }[] };
  vpc_services?: { binding: string; service_id: string }[];
  routes?: ProductionRoute[];
}

type ProductionRoute = { pattern: string; zone_name?: string; custom_domain?: true };
const privateVariables = ["CONSOLE_HOST", "CONSOLE_EMAIL_DOMAIN", "RUNTIME_MCP_ORIGIN"] as const;
const EGRESS_PROXY_BINDING = "EGRESS_PROXY";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function productionConfig(base: Config, input: unknown) {
  const invalid = () => new Error("Invalid private production Worker configuration");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const settings = input as Record<string, unknown>;
  const { name, databaseName, databaseId, routes, vars, egressProxyServiceId } = settings;
  if (Object.keys(settings).some(key => !["name", "databaseName", "databaseId", "routes", "vars", "egressProxyServiceId"].includes(key)) ||
      typeof egressProxyServiceId !== "string" || !uuid.test(egressProxyServiceId) ||
      typeof name !== "string" || !/^[a-z0-9-]{1,63}$/.test(name) || name === base.name ||
      typeof databaseName !== "string" || !/^[a-zA-Z0-9_-]{1,63}$/.test(databaseName) ||
      typeof databaseId !== "string" || !uuid.test(databaseId) ||
      !Array.isArray(routes) || routes.length < 3 || !vars || typeof vars !== "object" || Array.isArray(vars)) throw invalid();
  const variables = vars as Record<string, unknown>;
  if (Object.keys(variables).length !== privateVariables.length ||
      privateVariables.some(key => typeof variables[key] !== "string" || !/^[a-z0-9.\-:/]+$/.test(variables[key]))) throw invalid();
  const host = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
  const values = variables as Record<(typeof privateVariables)[number], string>;
  if (!host.test(values.CONSOLE_HOST) || !host.test(values.CONSOLE_EMAIL_DOMAIN) ||
      !values.RUNTIME_MCP_ORIGIN.startsWith("https://") || !host.test(values.RUNTIME_MCP_ORIGIN.slice(8))) throw invalid();
  const checkedRoutes = routes.map((route: unknown): ProductionRoute => {
    if (!route || typeof route !== "object" || Array.isArray(route)) throw invalid();
    const {pattern, zone_name, custom_domain, ...extra} = route as Record<string, unknown>;
    if (Object.keys(extra).length || typeof pattern !== "string") throw invalid();
    if (custom_domain === true && zone_name === undefined && host.test(pattern)) return {pattern,custom_domain:true};
    if (custom_domain === undefined && typeof zone_name === "string" && host.test(zone_name) &&
        pattern.endsWith("/*") && host.test(pattern.slice(0,-2))) return {pattern,zone_name};
    throw invalid();
  });
  if (new Set(checkedRoutes.map(route=>route.pattern)).size !== checkedRoutes.length ||
      ![values.CONSOLE_HOST,values.RUNTIME_MCP_ORIGIN.slice(8)].every(domain=>
        checkedRoutes.some(route=>route.custom_domain && route.pattern === domain))) throw invalid();
  return { ...base, vpc_services: [{ binding: EGRESS_PROXY_BINDING, service_id: egressProxyServiceId }],
    name, routes: checkedRoutes, vars: { ...base.vars, ...values },
    d1_databases: base.d1_databases.map(db => db.binding === "DB" ? {...db,database_name:databaseName,database_id:databaseId} : db) };
}
export function assertVersion(version: Version, config: Config, sha: string, previous?: Version): void {
  if (version.annotations["workers/message"] !== `release ${sha}`) throw new Error("Version source annotation mismatch");
  const runtime = version.resources.script_runtime;
  if (runtime.compatibility_date !== config.compatibility_date ||
      JSON.stringify([...runtime.compatibility_flags].sort()) !== JSON.stringify([...config.compatibility_flags].sort()) ||
      !runtime.compatibility_flags.includes("global_fetch_strictly_public")) throw new Error("Version runtime mismatch");
  const bindings = version.resources.bindings;
  for (const name of config.secrets.required) {
    if (!bindings.some(b => b.name === name && b.type === "secret_text")) throw new Error("Required secret is absent");
  }
  for (const [name, text] of Object.entries(config.vars)) {
    if (!bindings.some(b => b.name === name && b.type === "plain_text" && b.text === text)) throw new Error("Version variable mismatch");
  }
  for (const db of config.d1_databases) {
    if (!bindings.some(b => b.name === db.binding && b.type === "d1" && b.id === db.database_id)) throw new Error("D1 binding mismatch");
  }
  for (const vpc of config.vpc_services ?? []) {
    if (!bindings.some(b => b.name === vpc.binding && b.type === "vpc_service" && b.service_id === vpc.service_id)) throw new Error("VPC Service binding mismatch");
  }
  for (const object of config.durable_objects.bindings) {
    const binding = bindings.find(b => b.name === object.name && b.type === "durable_object_namespace" && b.class_name === object.class_name);
    if (!binding?.namespace_id) throw new Error("Durable Object binding mismatch");
    if (previous && !previous.resources.bindings.some(b => b.name === object.name && b.namespace_id === binding.namespace_id)) throw new Error("Durable Object namespace changed");
  }
}
/**
 * Automatic release must not carry a configuration, migration or egress-proxy change. An
 * operator approves one by dispatching CI on main with `approve_config_change`, after
 * ordering the proxy deployment; the approved release applies pending migrations itself
 * right before cutover. Approval also accepts that the running version's bindings and
 * variables differ from the candidate configuration. The D1 migration ledger is verified
 * either way.
 */
export function releaseConfigScope(
  oldConfig: unknown,
  newConfig: unknown,
  operatorOwnedFilesChanged: boolean,
  approved: boolean
): "unchanged" | "approved" {
  const comparable = (value: unknown) => {
    const { build: _build, ...rest } = value as Record<string, unknown>;
    return JSON.stringify(rest);
  };
  if (approved) return "approved";
  if (comparable(oldConfig) !== comparable(newConfig)) throw new Error("Deployment configuration change requires operator review");
  if (operatorOwnedFilesChanged) throw new Error("Migration or egress change requires operator review");
  return "unchanged";
}
export function assertDeployment(deployment: Deployment, version: string): void {
  if (deployment.versions.length !== 1 || deployment.versions[0].version_id !== version || deployment.versions[0].percentage !== 100) throw new Error("Deployment is not the expected version at 100%");
}
/** The repository migrations the D1 ledger has not applied yet. The ledger must be a leading run
 * of the repository's migration files: an unknown name or a gap needs operator review. */
export function pendingMigrations(expected: string[], applied: string[]): string[] {
  const files = [...expected].sort();
  const ledger = [...applied].sort();
  if (!files.length || ledger.length > files.length || ledger.some((name, index) => name !== files[index])) {
    throw new Error("D1 migration ledger differs from the repository migrations; operator review required");
  }
  return files.slice(ledger.length);
}
/** The strings the production configuration adds to the public template, with each URL's and
 * route's bare host: none of them may reach a public log. */
export function privateValues(base: unknown, config: unknown): string[] {
  const strings = (value: unknown): string[] => typeof value === "string" ? [value]
    : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  const known = new Set(strings(base));
  return [...new Set(strings(config).filter(value => !known.has(value))
    .flatMap(value => [value, value.replace(/^https:\/\//, "").replace(/\/\*$/, "")]))];
}
/** A failed Wrangler step's error lines for a public log: from its first error, at most 20 lines,
 * without colour codes, private configuration values or identifiers. */
export function wranglerFailure(log: string, hidden: readonly string[]): string {
  const lines = log.replace(/\u001b\[[0-9;]*m/g, "").split("\n");
  const first = lines.findIndex(line => line.includes("[ERROR]"));
  let text = (first < 0 ? lines.slice(-20) : lines.slice(first, first + 20)).join("\n");
  for (const value of [...hidden].filter(value => value.length >= 4).sort((a, b) => b.length - a.length)) text = text.split(value).join("<private>");
  return text.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "<id>").replace(/\b[0-9a-f]{32,}\b/gi, "<id>");
}
/** Operator readiness passes only when every production dependency reports ready, not on HTTP 200 alone. */
export function assertReadiness(readiness: unknown): void {
  const value = readiness !== null && typeof readiness === "object" ? readiness as Record<string, unknown> : {};
  if (value.kind !== "readiness" || value.database !== "available" || value.token_authority_binding !== "available" ||
      value.egress_proxy !== "configured") throw new Error("Operator readiness contract failed");
}
interface ConsoleClient { consoleClientDigest: string; consoleChunks: Record<string, string> }
interface ConsoleStyles { consoleStylesDigest: string; consolePageStyles: Record<string, string> }
const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** Every Console asset path the verified candidate serves, with the digest of its exact bytes. */
export function consoleAssets(client: ConsoleClient, styles: ConsoleStyles): [path: string, digest: string][] {
  return [
    [`/admin/console-${client.consoleClientDigest}.js`, client.consoleClientDigest],
    [`/admin/console-${styles.consoleStylesDigest}.css`, styles.consoleStylesDigest],
    ...Object.entries({ ...client.consoleChunks, ...styles.consolePageStyles }).map(([path, source]): [string, string] => [path, sha256(source)])
  ];
}
export interface ProductionCheck {
  fetch: (url: string) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  /** The most the check waits between reads of one target, in total. */
  budgetMs?: number;
}
/** The wait after a failed attempt: 2 s, doubled each time and capped at 16 s, until the budget is spent. */
const nextWait = (attempt: number, waited: number, budget: number): number => Math.min(2_000 * 2 ** (attempt - 1), 16_000, budget - waited);
/** Why a request got no response, as a bare error code: the error's own words may name a private host. */
function connectionFailure(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "timed out";
  const code = error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : null;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "no response";
}
/** One connection can fail while a cutover settles, so a request that got no response is sent again within
 * `budgetMs`. Any response is final, whatever its status: it is what production answered. */
export async function reachEndpoint(label: string, url: string, check: ProductionCheck): Promise<Response> {
  const budget = check.budgetMs ?? 30_000;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let failure: string;
    try { return await check.fetch(url); } catch (error) { failure = connectionFailure(error); }
    const delay = nextWait(attempt, waited, budget);
    if (delay <= 0) throw new Error(`${label} request failed after ${attempt} attempts over ${waited / 1000} s (${failure})`);
    check.log(`${label}: attempt ${attempt} ${failure}; requesting again in ${delay / 1000} s`);
    await check.sleep(delay);
    waited += delay;
  }
}
/** A new version reaches Cloudflare's locations over seconds, so right after cutover one may still
 * serve the previous bytes. Each asset is read again with doubling waits (2 s, capped at 16 s) for at
 * most `budgetMs` in total, and fails only if its bytes never match the candidate's. */
export async function verifyConsoleAsset(origin: string, path: string, digest: string, check: ProductionCheck): Promise<number> {
  const budget = check.budgetMs ?? 60_000;
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    const outcome = await check.fetch(origin + path).then(
      async response => !response.ok ? `HTTP ${response.status}` : sha256(new Uint8Array(await response.arrayBuffer())) === digest ? null : "other bytes",
      () => "request failed"
    );
    if (outcome === null) {
      check.log(`Deployed Console ${path}: candidate bytes PASS (attempt ${attempt})`);
      return attempt;
    }
    const delay = nextWait(attempt, waited, budget);
    if (delay <= 0) throw new Error(`Deployed Console asset ${path} differs from verified candidate after ${attempt} attempts over ${waited / 1000} s (${outcome})`);
    check.log(`Deployed Console ${path}: attempt ${attempt} ${outcome}; reading again in ${delay / 1000} s`);
    await check.sleep(delay);
    waited += delay;
  }
}
/** After cutover: zone-routed health, operator readiness and the deployed Console bytes match the candidate. */
async function smoke(config: Config): Promise<void> {
  const checkWith = (headers?: Record<string, string>): ProductionCheck => ({
    fetch: url => fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(30_000) }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), log: line => console.log(line)
  });
  for (const route of (config.routes ?? []).filter(route => !route.custom_domain)) {
    const response = await reachEndpoint("Production health", `https://${route.pattern.slice(0, -2)}/healthz`, checkWith());
    if (!response.ok) throw new Error(`Production health failed (HTTP ${response.status})`);
    if ((await response.json().catch(() => null) as { ok?: unknown } | null)?.ok !== true) throw new Error("Worker health failed");
  }
  console.log("Production health: PASS");
  const secret = process.env.ADMIN_SECRET;
  if (!secret) throw new Error("Missing operator readiness credential");
  const readiness = await reachEndpoint("Operator readiness", `https://${CODEX_API_HOSTNAME}/admin/readiness`, checkWith({ Authorization: `Bearer ${secret}` }));
  if (!readiness.ok) throw new Error(`Operator readiness HTTP ${readiness.status}`);
  assertReadiness(await readiness.json().catch(() => null));
  console.log("Operator readiness: HTTP 200; provider task not exercised");
  for (const [path, digest] of consoleAssets(consoleClient, consoleStyles)) {
    await verifyConsoleAsset(`https://${config.vars.CONSOLE_HOST}`, path, digest, checkWith());
  }
}
async function run(mode: string): Promise<void> {
  const configPath = process.env.WRANGLER_CONFIG_PATH;
  if (!configPath) throw new Error("Missing private production Worker configuration path");
  if (mode === "prepare") {
    try {
      const base: Config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
      const settings: unknown = JSON.parse(process.env.WRANGLER_PRODUCTION_SETTINGS ?? "");
      writeFileSync(configPath, JSON.stringify(productionConfig(base, settings)), { mode: 0o600, flag: "wx" });
    } catch { throw new Error("Unable to create private production Worker configuration"); }
    return;
  }
  const config: Config = JSON.parse(readFileSync(configPath, "utf8"));
  if (mode === "smoke") return smoke(config);
  if (mode === "failure") {
    const log = process.argv[3];
    if (!log) throw new Error("Missing Wrangler log path");
    const hidden = [...privateValues(JSON.parse(readFileSync("wrangler.jsonc", "utf8")), config), process.env.CLOUDFLARE_ACCOUNT_ID ?? ""];
    console.log(wranglerFailure(readFileSync(log, "utf8"), hidden));
    return;
  }
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const account = process.env.CLOUDFLARE_ACCOUNT_ID, token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error("Missing Cloudflare release credentials");
  const base = `/workers/scripts/${config.name}`;
  async function api<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
      method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000), redirect: "error",
    });
    const data = await response.json() as { success: boolean; result: T };
    if (!response.ok || !data.success) throw new Error(`Cloudflare release read failed: HTTP ${response.status}`);
    return data.result;
  }
  const pending = async () => {
    const expected = readdirSync("migrations").filter(name => name.endsWith(".sql"));
    const files: string[] = [];
    for (const db of config.d1_databases) {
      const result = await api<{ success: boolean; results: { name: string }[] }[]>(`/d1/database/${db.database_id}/query`, { sql: "SELECT name FROM d1_migrations ORDER BY name" });
      if (!result[0]?.success) throw new Error("D1 migration query failed");
      files.push(...pendingMigrations(expected, result[0].results.map(row => row.name)));
    }
    return files;
  };
  if (mode === "migrated") {
    if ((await pending()).length) throw new Error("D1 migration ledger still lacks repository migrations; do not switch traffic");
    console.log("D1 migration ledger names exactly the repository migrations.");
    return;
  }
  const deployment = async () => {
    const result = await api<{ deployments: Deployment[] }>(`${base}/deployments`);
    if (!result.deployments[0]) throw new Error("No current deployment");
    return result.deployments[0];
  };
  if (mode === "preflight") {
    const current = await deployment();
    if (current.versions.length !== 1) throw new Error("Split deployment requires operator review");
    const previous = await api<Version>(`${base}/versions/${current.versions[0].version_id}`);
    assertDeployment(current, previous.id);
    const oldSha = previous.annotations["workers/message"]?.match(/^release ([a-f0-9]{40})$/)?.[1];
    if (!oldSha) throw new Error("Current release source cannot be established");
    // A migration, egress-node or configuration change needs operator approval.
    const operatorOwnedFilesChanged = execFileSync("git", ["diff", "--name-only", oldSha, sha, "--", "migrations", "deploy/egress-proxy/*.mjs", "deploy/egress-proxy/egress-protocol.json"], { encoding: "utf8" }).trim() !== "";
    const scope = releaseConfigScope(
      JSON.parse(execFileSync("git", ["show", `${oldSha}:wrangler.jsonc`], { encoding: "utf8" })),
      JSON.parse(readFileSync("wrangler.jsonc", "utf8")),
      operatorOwnedFilesChanged,
      process.env.RELEASE_CONFIG_CHANGE_APPROVED === "true"
    );
    if (scope === "unchanged") assertVersion(previous, config, oldSha);
    const migrations = await pending();
    if (migrations.length && scope !== "approved") throw new Error("Pending migration requires operator review");
    writeFileSync("tmp/release-before.json", JSON.stringify({ deployment: current.id, version: previous.id, sha: oldSha }));
    console.log(`Preflight passed (configuration ${scope}; ${migrations.length} pending migrations applied before cutover); existing version is the code rollback target. No data rollback or egress update.`);
  } else {
    const before = JSON.parse(readFileSync("tmp/release-before.json", "utf8")) as { deployment: string; version: string; sha: string };
    const records = readFileSync("tmp/wrangler-upload.jsonl", "utf8").trim().split("\n").map(line => JSON.parse(line));
    const uploads = records.filter(row => row.type === "version-upload" && row.worker_name === config.name);
    if (uploads.length !== 1 || typeof uploads[0].version_id !== "string") throw new Error("Upload result is ambiguous; reconcile before retry");
    const version = await api<Version>(`${base}/versions/${uploads[0].version_id}`);
    const previous = await api<Version>(`${base}/versions/${before.version}`);
    assertVersion(version, config, sha, previous);
    const current = await deployment();
    if (mode === "uploaded") {
      if (current.id !== before.deployment) throw new Error("Production changed during upload; do not switch traffic");
      if (!process.env.GITHUB_OUTPUT) throw new Error("Missing Actions output destination");
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${version.id}\n`);
    } else if (mode === "deployed") {
      assertDeployment(current, version.id);
      const evidence = { sha, version: version.id, deployment: current.id, traffic: 100, rollbackVersion: before.version, rollbackSha: before.sha, run: process.env.GITHUB_RUN_ID };
      writeFileSync("tmp/release-evidence.json", JSON.stringify(evidence, null, 2) + "\n");
      console.log(JSON.stringify(evidence));
    } else throw new Error("Unknown release phase");
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv[2]).catch(error => { console.error(error instanceof Error ? error.message : "Release failed"); process.exitCode = 1; });
}

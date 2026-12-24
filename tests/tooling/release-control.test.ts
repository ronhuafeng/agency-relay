import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { assertDeployment, assertReadiness, assertVersion, consoleAssets, pendingMigrations, privateValues, wranglerFailure, productionConfig, reachEndpoint, releaseConfigScope, verifyConsoleAsset } from "../../scripts/release-control";

it("adds only production deployment values to the verified local configuration", () => {
  const base = {name:"agency-relay-local", routes:[], compatibility_date:"2026-06-24", compatibility_flags:["global_fetch_strictly_public"],
    vars:{RUNTIME_MCP_ORIGIN:"",PUBLIC_SETTING:"30"}, secrets:{required:["KEY"]},
    d1_databases:[{binding:"DB",database_id:"local",migrations_dir:"migrations"}],durable_objects:{bindings:[]}};
  const settings = {name:"relay-primary",databaseName:"relay",databaseId:"1b26b984-8450-4220-bae0-330609b7cb9c",
    routes:[{pattern:"api.example.test/*",zone_name:"example.test"}, {pattern:"mcp.example.test",custom_domain:true}, {pattern:"console.example.test",custom_domain:true}],
    vars:{CONSOLE_HOST:"console.example.test",CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:"https://mcp.example.test"},egressProxyServiceId:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"};
  expect(productionConfig(base,settings)).toMatchObject({name:"relay-primary",routes:settings.routes,
    vars:{...settings.vars,PUBLIC_SETTING:"30"},compatibility_flags:["global_fetch_strictly_public"],
    d1_databases:[{binding:"DB",database_id:settings.databaseId,migrations_dir:"migrations"}]});
  expect(base.routes).toEqual([]);
  expect(() => productionConfig(base,{...settings,vars:{...settings.vars,PUBLIC_SETTING:"30"}})).toThrow();
  expect(() => productionConfig(base,{...settings,routes:[settings.routes[0],settings.routes[1],settings.routes[1]]})).toThrow();
});

it("lets the D1 ledger lag the repository's migration files but never differ from them", () => {
  const expected = ["0001_schema.sql", "0002_next.sql"];
  expect(pendingMigrations(expected, expected)).toEqual([]);
  // The ledger is a set of names: the order a query returns them in is not a difference.
  expect(pendingMigrations(expected, ["0002_next.sql", "0001_schema.sql"])).toEqual([]);
  // Files the ledger lacks after its last applied name are pending, in file order.
  expect(pendingMigrations(expected, ["0001_schema.sql"])).toEqual(["0002_next.sql"]);
  expect(pendingMigrations(["0002_next.sql", "0001_schema.sql"], [])).toEqual(expected);
  // A gap is not pending: a later migration ran without an earlier one.
  expect(() => pendingMigrations(expected, ["0002_next.sql"])).toThrow();
  // A ledger name the repository lacks is unknown, whether it sorts before or after the files.
  expect(() => pendingMigrations(expected, [...expected, "0001_retired.sql"])).toThrow();
  expect(() => pendingMigrations(expected, [...expected, "0003_future.sql"])).toThrow();
  expect(() => pendingMigrations(expected, ["0001_schema.sql", "0002_other.sql"])).toThrow();
  expect(() => pendingMigrations(expected, [...expected, "0002_next.sql"])).toThrow();
  // A checkout without migration files cannot match anything, not even an empty ledger.
  expect(() => pendingMigrations([], [])).toThrow();
});

it("requires the exact source, runtime, secrets, database and stable namespace before cutover", () => {
  const config = { name: "fixture", compatibility_date: "2026-06-24", compatibility_flags: ["global_fetch_strictly_public"], vars: { MODE: "production" }, secrets: { required: ["SECRET"] }, d1_databases: [{binding:"DB",database_id:"database"}], durable_objects: {bindings:[{name:"AUTH",class_name:"Authority"}]} };
  const version = { id: "new", annotations: {"workers/message":"release sha"}, resources: {script_runtime:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags}, bindings:[
    {name:"SECRET",type:"secret_text"}, {name:"MODE",type:"plain_text",text:"production"},
    {name:"DB",type:"d1",id:"database"}, {name:"AUTH",type:"durable_object_namespace",class_name:"Authority",namespace_id:"namespace"},
  ]}};
  expect(() => assertVersion(version, config, "sha", version)).not.toThrow();
  expect(() => assertVersion(version, config, "wrong", version)).toThrow("annotation");
  for (const name of ["SECRET","MODE","DB","AUTH"]) {
    const broken = structuredClone(version);
    broken.resources.bindings = broken.resources.bindings.filter(binding => binding.name !== name);
    expect(() => assertVersion(broken, config, "sha", version)).toThrow();
  }
  const moved = structuredClone(version);
  moved.resources.bindings[3].namespace_id = "different";
  expect(() => assertVersion(moved, config, "sha", version)).toThrow("namespace changed");
  const flags = structuredClone(version);
  flags.resources.script_runtime.compatibility_flags = [];
  expect(() => assertVersion(flags, config, "sha", version)).toThrow("runtime mismatch");
});
it("requires authoritative 100 percent deployment rather than upload success", () => {
  expect(() => assertDeployment({id:"deployment",versions:[{version_id:"expected",percentage:100}]}, "expected")).not.toThrow();
  expect(() => assertDeployment({id:"deployment",versions:[{version_id:"other",percentage:100}]}, "expected")).toThrow();
  expect(() => assertDeployment({id:"deployment",versions:[{version_id:"expected",percentage:50},{version_id:"old",percentage:50}]}, "expected")).toThrow();
});

it("requires the production egress VPC Service from private settings", () => {
  const base = {name:"agency-relay-local", routes:[], compatibility_date:"2026-06-24", compatibility_flags:["global_fetch_strictly_public"],
    vars:{PUBLIC_SETTING:"30"}, secrets:{required:["KEY"]},
    d1_databases:[{binding:"DB",database_id:"local",migrations_dir:"migrations"}],durable_objects:{bindings:[]}};
  const settings = {name:"relay-primary",databaseName:"relay",databaseId:"1b26b984-8450-4220-bae0-330609b7cb9c",
    routes:[{pattern:"mcp.example.test",custom_domain:true}, {pattern:"console.example.test",custom_domain:true}, {pattern:"api.example.test/*",zone_name:"example.test"}],
    vars:{CONSOLE_HOST:"console.example.test",CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:"https://mcp.example.test"}};
  const serviceId = "6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f";

  // The production VPC Service is mandatory and comes only from private settings.
  const config = productionConfig(base, {...settings, egressProxyServiceId:serviceId});
  expect(config.vpc_services).toEqual([{binding:"EGRESS_PROXY",service_id:serviceId}]);
  expect(config.vars).toEqual({...base.vars, ...settings.vars});

  for (const invalid of [
    {},
    {egressProxyServiceId:"not-a-uuid"},
    {egressProxyServiceId:42},
    {egressProxyServiceId:serviceId, unexpectedSetting:true},
  ]) expect(() => productionConfig(base, {...settings, ...invalid})).toThrow();
});

it("requires the exact VPC Service binding before cutover", () => {
  const config = { name: "fixture", compatibility_date: "2026-06-24", compatibility_flags: ["global_fetch_strictly_public"], vars: {}, secrets: { required: [] }, d1_databases: [], durable_objects: {bindings:[]},
    vpc_services: [{binding:"EGRESS_PROXY", service_id:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"}] };
  const version = { id: "new", annotations: {"workers/message":"release sha"}, resources: {script_runtime:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags}, bindings:[
    {name:"EGRESS_PROXY",type:"vpc_service",service_id:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"},
  ]}};
  expect(() => assertVersion(version, config, "sha", version)).not.toThrow();
  const otherService = structuredClone(version);
  otherService.resources.bindings[0].service_id = "00000000-0000-4000-8000-000000000002";
  expect(() => assertVersion(otherService, config, "sha", version)).toThrow("VPC Service binding mismatch");
  const otherName = structuredClone(version);
  otherName.resources.bindings[0].name = "PROBE";
  expect(() => assertVersion(otherName, config, "sha", version)).toThrow("VPC Service binding mismatch");
  const otherType = structuredClone(version);
  otherType.resources.bindings[0].type = "service";
  expect(() => assertVersion(otherType, config, "sha", version)).toThrow("VPC Service binding mismatch");
});

it("stops configuration, migration or egress changes unless an operator approved them", () => {
  const deployed = { name: "relay", vars: { A: "1" }, build: { command: "old" } };
  expect(releaseConfigScope(deployed, { ...deployed, build: { command: "new" } }, false, false)).toBe("unchanged");
  const changed = { ...deployed, vars: { A: "2" } };
  expect(() => releaseConfigScope(deployed, changed, false, false)).toThrow("operator review");
  expect(() => releaseConfigScope(deployed, deployed, true, false)).toThrow("operator review");
  expect(releaseConfigScope(deployed, changed, true, true)).toBe("approved");
});

it("accepts operator readiness only when every production dependency reports ready", () => {
  const ready = {kind:"readiness",database:"available",token_authority_binding:"available",egress_proxy:"configured"};
  expect(() => assertReadiness(ready)).not.toThrow();
  // An HTTP 200 body that is not the readiness contract, or names one dependency unready, fails the smoke.
  for (const broken of [null, "ok", [], {}, {...ready, kind:"health"}, {...ready, database:"unavailable"},
    {...ready, token_authority_binding:"missing"}, {...ready, egress_proxy:"missing"}, {...ready, egress_proxy:undefined}]) {
    expect(() => assertReadiness(broken)).toThrow("readiness contract");
  }
});

it("expects each served Console asset by the digest of the candidate's exact bytes", () => {
  // Independent oracle: published SHA-256 of the UTF-8 bytes "a" and "中".
  const a = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";
  const cjk = "a567bdaa11367f260f0708391f4d10766b5962f565d9e432f17981a3584fe1e2";
  const assets = consoleAssets({consoleClientDigest:"client", consoleChunks:{"/admin/console-part-1.js":"a"}},
    {consoleStylesDigest:"styles", consolePageStyles:{"/admin/console-page-1.css":"中"}});
  expect(new Map(assets)).toEqual(new Map([
    ["/admin/console-client.js","client"], ["/admin/console-styles.css","styles"],
    ["/admin/console-part-1.js",a], ["/admin/console-page-1.css",cjk]
  ]));
});

describe("the deployed Console asset check", () => {
  const candidate = "candidate bytes";
  const digest = createHash("sha256").update(candidate).digest("hex");
  // Each entry answers one read: a body served with 200, an HTTP status, or a failed request.
  function edge(answers: Array<string | number | Error>) {
    const urls: string[] = [], waits: number[] = [], lines: string[] = [];
    const check = {
      fetch: async (url: string) => {
        urls.push(url);
        const answer = answers[Math.min(urls.length - 1, answers.length - 1)]!;
        if (answer instanceof Error) throw answer;
        return typeof answer === "number" ? new Response("missing", {status: answer}) : new Response(answer);
      },
      sleep: async (ms: number) => { waits.push(ms); },
      log: (line: string) => { lines.push(line); }
    };
    return {check, urls, waits, lines};
  }

  it("accepts the candidate's bytes on the first read without waiting", async () => {
    const e = edge([candidate]);
    await expect(verifyConsoleAsset("https://console.example.test", "/admin/console-part-1.js", digest, e.check)).resolves.toBe(1);
    expect(e.urls).toEqual(["https://console.example.test/admin/console-part-1.js"]);
    expect(e.waits).toEqual([]);
    expect(e.lines).toEqual(["Deployed Console /admin/console-part-1.js: candidate bytes PASS (attempt 1)"]);
  });

  it("reads a location still serving the previous version again until the candidate arrives", async () => {
    const e = edge(["previous bytes", 404, new Error("socket closed"), candidate]);
    await expect(verifyConsoleAsset("https://console.example.test", "/admin/page.css", digest, e.check)).resolves.toBe(4);
    expect(e.waits).toEqual([2_000, 4_000, 8_000]);
    expect(e.lines).toEqual([
      "Deployed Console /admin/page.css: attempt 1 other bytes; reading again in 2 s",
      "Deployed Console /admin/page.css: attempt 2 HTTP 404; reading again in 4 s",
      "Deployed Console /admin/page.css: attempt 3 request failed; reading again in 8 s",
      "Deployed Console /admin/page.css: candidate bytes PASS (attempt 4)"
    ]);
  });

  it("fails naming the asset once the bytes never match within the budget", async () => {
    const e = edge(["previous bytes"]);
    await expect(verifyConsoleAsset("https://console.example.test", "/admin/page.css", digest, e.check))
      .rejects.toThrow("Deployed Console asset /admin/page.css differs from verified candidate after 7 attempts over 60 s (other bytes)");
    expect(e.waits).toEqual([2_000, 4_000, 8_000, 16_000, 16_000, 14_000]);
    expect(e.waits.reduce((sum, wait) => sum + wait, 0)).toBe(60_000);
    // A smaller budget bounds the waits the same way.
    const short = edge([500]);
    await expect(verifyConsoleAsset("https://console.example.test", "/admin/page.css", digest, {...short.check, budgetMs: 5_000})).rejects.toThrow("(HTTP 500)");
    expect(short.waits).toEqual([2_000, 3_000]);
  });
});

describe("a production endpoint request", () => {
  const url = "https://private.example.test/healthz";
  // Each entry answers one request: a status, or the error a request without a response ends in.
  function endpoint(answers: Array<number | Error>) {
    const waits: number[] = [], lines: string[] = []; let requests = 0;
    const check = {
      fetch: async () => {
        const answer = answers[Math.min(requests++, answers.length - 1)]!;
        if (answer instanceof Error) throw answer;
        return new Response("{}", {status: answer});
      },
      sleep: async (ms: number) => { waits.push(ms); }, log: (line: string) => { lines.push(line); }
    };
    return {check, waits, lines, requests: () => requests};
  }
  const refused = () => new TypeError("fetch failed", {cause: Object.assign(new Error("connect private.example.test"), {code: "ECONNRESET"})});

  it("is sent again after a connection failure and then returns what production answers", async () => {
    const e = endpoint([refused(), new DOMException("private.example.test", "TimeoutError"), 200]);
    expect((await reachEndpoint("Production health", url, e.check)).status).toBe(200);
    expect(e.waits).toEqual([2_000, 4_000]);
    expect(e.lines).toEqual(["Production health: attempt 1 ECONNRESET; requesting again in 2 s", "Production health: attempt 2 timed out; requesting again in 4 s"]);
  });

  it("takes any response as final, so a failing status is never retried into a pass", async () => {
    for (const status of [403, 500, 503]) {
      const e = endpoint([status, 200]);
      expect((await reachEndpoint("Production health", url, e.check)).status).toBe(status);
      expect([e.requests(), e.waits]).toEqual([1, []]);
    }
  });

  it("fails once the budget is spent, without naming the host", async () => {
    const e = endpoint([refused()]);
    await expect(reachEndpoint("Operator readiness", url, e.check)).rejects.toThrow(/^Operator readiness request failed after 5 attempts over 30 s \(ECONNRESET\)$/);
    expect(e.waits).toEqual([2_000, 4_000, 8_000, 16_000]);
    // An unfamiliar error is reported without its words, which may name the host.
    const odd = endpoint([new Error("private.example.test unreachable")]);
    await expect(reachEndpoint("Production health", url, {...odd.check, budgetMs: 1_000})).rejects.toThrow(/^Production health request failed after 2 attempts over 1 s \(no response\)$/);
    expect([...e.lines, ...odd.lines].join()).not.toContain("private");
  });
});

it("prints a failed Wrangler step's error without the production configuration's values or identifiers", () => {
  const base = {name:"agency-relay-local", routes:[], compatibility_date:"2026-06-24", compatibility_flags:["global_fetch_strictly_public"],
    vars:{RUNTIME_MCP_ORIGIN:"",PUBLIC_SETTING:"30"}, secrets:{required:["KEY"]},
    d1_databases:[{binding:"DB",database_id:"local",migrations_dir:"migrations"}],durable_objects:{bindings:[]}};
  const settings = {name:"relay-primary",databaseName:"relay-ledger",databaseId:"1b26b984-8450-4220-bae0-330609b7cb9c",
    routes:[{pattern:"api.example.test/*",zone_name:"example.test"}, {pattern:"mcp.example.test",custom_domain:true}, {pattern:"console.example.test",custom_domain:true}],
    vars:{CONSOLE_HOST:"console.example.test",CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:"https://mcp.example.test"},egressProxyServiceId:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"};
  const account = "0123456789abcdef0123456789abcdef";
  const hidden = [...privateValues(base, productionConfig(base, settings)), account];
  const log = [
    "Resource location: remote",
    "Migrations to be applied: 0019_denial_reason_codes.sql",
    "\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m Migration 0019_denial_reason_codes.sql failed with the following errors:",
    `✘ [ERROR] A request to the Cloudflare API (/accounts/${account}/d1/database/1b26b984-8450-4220-bae0-330609b7cb9c/query) failed.`,
    "  You do not have permission to perform this operation. [code: 7500]",
    "  Worker relay-primary on api.example.test, database relay-ledger, console https://console.example.test, service 6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f",
    ...Array.from({length: 30}, (_, index) => `  trailing ${index}`)
  ].join("\n");
  const shown = wranglerFailure(log, hidden);
  // The cause survives: the failed migration, the message and Cloudflare's code.
  expect(shown).toContain("Migration 0019_denial_reason_codes.sql failed");
  expect(shown).toContain("You do not have permission to perform this operation. [code: 7500]");
  // It starts at the first error, carries no colour codes and stops after 20 lines.
  expect(shown.startsWith("✘ [ERROR] Migration")).toBe(true);
  expect(shown).not.toContain("Resource location");
  expect(shown).not.toContain("\u001b");
  expect(shown.split("\n")).toHaveLength(20);
  // No production value or identifier reaches the public log.
  for (const value of [account, "1b26b984-8450-4220-bae0-330609b7cb9c", "6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f", "relay-primary", "relay-ledger",
    "api.example.test", "console.example.test", "mcp.example.test", "example.test"]) expect(shown).not.toContain(value);
  // Without an error line it shows the end of the output, still redacted.
  expect(wranglerFailure("ok\nupload to relay-primary stopped", hidden)).toBe("ok\nupload to <private> stopped");
});

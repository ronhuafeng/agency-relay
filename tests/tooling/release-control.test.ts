import { expect, it } from "vitest";
import { assertDeployment, assertVersion, assertMigrations, productionConfig, releaseConfigScope } from "../../scripts/release-control";

it("adds only production deployment values to the verified local configuration", () => {
  const base = {name:"agency-relay-local", routes:[], compatibility_date:"2026-06-24", compatibility_flags:["global_fetch_strictly_public"],
    vars:{RUNTIME_MCP_ORIGIN:"",RUNTIME_INSTALLATIONS:"[]"}, secrets:{required:["KEY"]},
    d1_databases:[{binding:"DB",database_id:"local",migrations_dir:"migrations"}],durable_objects:{bindings:[]}};
  const settings = {name:"relay-primary",databaseName:"relay",databaseId:"1b26b984-8450-4220-bae0-330609b7cb9c",
    routes:[{pattern:"api.example.test/*",zone_name:"example.test"}, {pattern:"mcp.example.test",custom_domain:true}, {pattern:"console.example.test",custom_domain:true}],
    vars:{ADMIN_DASHBOARD_HOST:"console.example.test",CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:"https://mcp.example.test"},codexEgressServiceId:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"};
  expect(productionConfig(base,settings)).toMatchObject({name:"relay-primary",routes:settings.routes,
    vars:{...settings.vars,RUNTIME_INSTALLATIONS:"[]"},compatibility_flags:["global_fetch_strictly_public"],
    d1_databases:[{binding:"DB",database_id:settings.databaseId,migrations_dir:"migrations"}]});
  const hostedVars = {
    SIWC_CLIENT_ID:"oaiapp_review_fixture", SIWC_REDIRECT_URI:"https://console.example.test/me/subscriptions/callback",
    SIWC_TOKEN_AUTH_METHOD:"client_secret_basic", SIWC_HOSTED_PLAN_APPROVED:"true", SIWC_PLAN_ACCOUNT_SCOPE:"personal_account"
  };
  const hostedConfig = productionConfig(base,{...settings, vars:{...settings.vars,...hostedVars}});
  expect(hostedConfig.vars).toMatchObject(hostedVars);
  expect(hostedConfig.secrets.required).toEqual(["KEY", "SIWC_CLIENT_SECRET"]);
  expect(productionConfig(base,{...settings, vars:{...settings.vars,...hostedVars, SIWC_TOKEN_AUTH_METHOD:"none"}})
    .secrets.required).toEqual(["KEY"]);
  expect(() => productionConfig(base,{...settings, vars:{...settings.vars, SIWC_CLIENT_ID:hostedVars.SIWC_CLIENT_ID}})).toThrow();
  expect(() => productionConfig(base,{...settings, vars:{...settings.vars,...hostedVars,
    SIWC_REDIRECT_URI:"https://other.example.test/me/subscriptions/callback"}})).toThrow();
  expect(() => productionConfig(base,{...settings, vars:{...settings.vars,...hostedVars, SIWC_CLIENT_SECRET:"fixture"}})).toThrow();
  expect(base.routes).toEqual([]);
  expect(() => productionConfig(base,{...settings,vars:{...settings.vars,RUNTIME_INSTALLATIONS:"[]"}})).toThrow();
  expect(() => productionConfig(base,{...settings,routes:[settings.routes[0],settings.routes[1],settings.routes[1]]})).toThrow();
});

it("requires every current migration without treating retained historical ledger names as pending work", () => {
  const expected = ["0001_initial.sql", "0002_current.sql"];
  expect(() => assertMigrations(expected, [...expected, "0001_retired.sql"])).not.toThrow();
  expect(() => assertMigrations(expected, ["0001_initial.sql"])).toThrow();
  expect(() => assertMigrations(expected, [...expected, "0003_future.sql"])).toThrow();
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

it("requires the production Codex egress VPC Service from private settings", () => {
  const base = {name:"agency-relay-local", routes:[], compatibility_date:"2026-06-24", compatibility_flags:["global_fetch_strictly_public"],
    vars:{RUNTIME_INSTALLATIONS:"[]"}, secrets:{required:["KEY"]},
    d1_databases:[{binding:"DB",database_id:"local",migrations_dir:"migrations"}],durable_objects:{bindings:[]}};
  const settings = {name:"relay-primary",databaseName:"relay",databaseId:"1b26b984-8450-4220-bae0-330609b7cb9c",
    routes:[{pattern:"mcp.example.test",custom_domain:true}, {pattern:"console.example.test",custom_domain:true}, {pattern:"api.example.test/*",zone_name:"example.test"}],
    vars:{ADMIN_DASHBOARD_HOST:"console.example.test",CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:"https://mcp.example.test"}};
  const serviceId = "6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f";

  // The production VPC Service is mandatory and comes only from private settings.
  const config = productionConfig(base, {...settings, codexEgressServiceId:serviceId});
  expect(config.vpc_services).toEqual([{binding:"CODEX_EGRESS",service_id:serviceId}]);
  expect(config.vars).toEqual({...base.vars, ...settings.vars});

  for (const invalid of [
    {},
    {codexEgressServiceId:"not-a-uuid"},
    {codexEgressServiceId:42},
    {codexEgressServiceId:serviceId, unexpectedSetting:true},
  ]) expect(() => productionConfig(base, {...settings, ...invalid})).toThrow();
});

it("requires the exact VPC Service binding before cutover", () => {
  const config = { name: "fixture", compatibility_date: "2026-06-24", compatibility_flags: ["global_fetch_strictly_public"], vars: {}, secrets: { required: [] }, d1_databases: [], durable_objects: {bindings:[]},
    vpc_services: [{binding:"CODEX_EGRESS", service_id:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"}] };
  const version = { id: "new", annotations: {"workers/message":"release sha"}, resources: {script_runtime:{compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags}, bindings:[
    {name:"CODEX_EGRESS",type:"vpc_service",service_id:"6d1f8a3e-2b4c-4d5e-8f90-1a2b3c4d5e6f"},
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

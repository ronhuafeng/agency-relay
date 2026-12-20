/**
 * Path projections of the Execution Plan catalog: historical ingress aliases and
 * the upstream URL a plan sends to. Both read the plan's declarations; neither
 * parses bodies, chooses between upstreams or matches prefixes.
 */
import {
  UPSTREAMS,
  listExecutionPlans,
  pathSegmentPattern,
  publicExecutionPlanPath,
  type ExecutionPlan
} from "./execution-plans";

const PARAMETER = /^\{([a-z_]+)\}$/;

/** Values of a template's `{name}` segments in a concrete path, or null when the shapes differ. */
function templateValues(template: string, pathname: string): Map<string, string> | null {
  const expected = template.split("/");
  const actual = pathname.split("/");
  if (expected.length !== actual.length) return null;
  const values = new Map<string, string>();
  for (const [index, part] of expected.entries()) {
    const name = PARAMETER.exec(part)?.[1];
    if (name) values.set(name, actual[index]!);
    else if (part !== actual[index]) return null;
  }
  return values;
}

function fillTemplate(template: string, values: ReadonlyMap<string, string>): string {
  return template.split("/").map(part => {
    const name = PARAMETER.exec(part)?.[1];
    if (!name) return part;
    const value = values.get(name);
    if (value === undefined) throw new Error(`Path template ${template} has no value for {${name}}`);
    return value;
  }).join("/");
}

/**
 * The upstream URL for a request already matched to `plan`: its declared origin,
 * its declared upstream path with canonical segment values, and the request query.
 */
export function upstreamUrl(plan: ExecutionPlan, request: URL): URL {
  const canonical = publicExecutionPlanPath(plan);
  const values = templateValues(canonical, request.pathname);
  if (!values) throw new Error(`Request path does not match Execution Plan ${plan.id}`);
  const target = new URL(fillTemplate(plan.upstream.path, values), UPSTREAMS[plan.upstream.id].origin);
  target.search = request.search;
  return target;
}

/** The ChatGPT backend path of a plan that reaches ChatGPT through the Codex egress shim. */
export function chatgptShimPath(plan: ExecutionPlan, request: URL): `/backend-api/${string}` {
  const path = upstreamUrl(plan, request).pathname;
  if (plan.upstream.id !== "chatgpt" || plan.upstream.egress !== "codex_shim" || !path.startsWith("/backend-api/")) {
    throw new Error(`Execution Plan ${plan.id} does not reach ChatGPT through the Codex egress shim`);
  }
  return path as `/backend-api/${string}`;
}

/** The declared ChatGPT path template the shim matches the path against and logs, e.g. `/backend-api/tbo/{dot}`. */
export function chatgptShimRouteTemplate(plan: ExecutionPlan): `/backend-api/${string}` {
  const template = plan.upstream.path;
  if (plan.upstream.id !== "chatgpt" || plan.upstream.egress !== "codex_shim" || !template.startsWith("/backend-api/")) {
    throw new Error(`Execution Plan ${plan.id} does not reach ChatGPT through the Codex egress shim`);
  }
  return template as `/backend-api/${string}`;
}

interface AliasRule {
  readonly alias: string;
  readonly canonical: string;
  readonly pattern: RegExp | null;
}

function aliasRules(plans: readonly ExecutionPlan[]): ReadonlyMap<string, readonly AliasRule[]> {
  const byHost = new Map<string, AliasRule[]>();
  for (const plan of plans) {
    const canonical = publicExecutionPlanPath(plan);
    for (const alias of plan.aliases ?? []) {
      const rules = byHost.get(plan.hostname) ?? [];
      const existing = rules.find(rule => rule.alias === alias);
      if (existing) {
        if (existing.canonical !== canonical) {
          throw new Error(`Alias ${alias} names two canonical paths on ${plan.hostname}`);
        }
        continue;
      }
      const parameterized = alias.split("/").some(part => PARAMETER.test(part));
      rules.push({
        alias,
        canonical,
        pattern: parameterized
          ? new RegExp(`^${alias.split("/").map(part => {
              const name = PARAMETER.exec(part)?.[1];
              return name === undefined ? part : pathSegmentPattern(name);
            }).join("/")}$`)
          : null
      });
      byHost.set(plan.hostname, rules);
    }
  }
  return byHost;
}

const ALIAS_RULES = aliasRules(listExecutionPlans());

/** Canonical path for an exact historical alias on this host, or null. */
export function canonicalAliasPath(hostname: string, pathname: string): string | null {
  for (const rule of ALIAS_RULES.get(hostname.toLowerCase()) ?? []) {
    if (rule.pattern === null) {
      if (rule.alias === pathname) return rule.canonical;
      continue;
    }
    if (!rule.pattern.test(pathname)) continue;
    const values = templateValues(rule.alias, pathname);
    if (values) return fillTemplate(rule.canonical, values);
  }
  return null;
}

/**
 * Rewrite an exact historical alias onto its canonical plan path. Method and
 * Upgrade stay on the request, so plan matching still rejects the wrong combination.
 */
export function canonicalIngressRequest(request: Request): Request {
  const url = new URL(request.url);
  const canonical = canonicalAliasPath(url.hostname, url.pathname);
  if (!canonical) return request;
  url.pathname = canonical;
  return new Request(url, request);
}

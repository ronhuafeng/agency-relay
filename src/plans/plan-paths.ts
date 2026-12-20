/**
 * Path projections of the Execution Plan catalog: ingress aliases, the upstream URL a plan sends
 * to and the segment values a request supplies. All read the plan's declarations; none parses
 * bodies, chooses between upstreams or matches prefixes.
 */
import { UPSTREAMS } from "./upstreams";
import {
  listExecutionPlans,
  pathTemplatePattern,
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

/**
 * The value of the `{name}` segment of `plan.path` in a request path already matched to `plan`.
 * The plan's generated matcher has validated it against the segment grammar.
 */
export function planPathValue(plan: Pick<ExecutionPlan, "id" | "path">, pathname: string, name: string): string {
  const value = templateValues(plan.path, pathname)?.get(name);
  if (value === undefined) throw new Error(`Request path does not supply {${name}} of Execution Plan ${plan.id}`);
  return value;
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
 * The upstream URL for a request already matched to `plan`: its declared origin, its upstream
 * path, and the request query. A plan whose upstream path is its own path forwards the matched
 * request path; any other upstream path takes its segment values from the request path.
 */
export function upstreamUrl(plan: ExecutionPlan, request: URL): URL {
  const target = new URL(upstreamPath(plan, request.pathname), UPSTREAMS[plan.upstream.id].origin);
  target.search = request.search;
  return target;
}

function upstreamPath(plan: ExecutionPlan, pathname: string): string {
  if (plan.upstream.path === plan.path) return pathname;
  const values = templateValues(plan.path, pathname);
  if (!values) throw new Error(`Request path does not match Execution Plan ${plan.id}`);
  return fillTemplate(plan.upstream.path, values);
}

interface AliasRule {
  readonly alias: string;
  readonly canonical: string;
  readonly pattern: RegExp | null;
}

function aliasRules(plans: readonly ExecutionPlan[]): ReadonlyMap<string, readonly AliasRule[]> {
  const byHost = new Map<string, AliasRule[]>();
  for (const plan of plans) {
    const canonical = plan.path;
    for (const alias of plan.aliases ?? []) {
      const rules = byHost.get(plan.hostname) ?? [];
      const existing = rules.find(rule => rule.alias === alias);
      if (existing) {
        if (existing.canonical !== canonical) {
          throw new Error(`Alias ${alias} names two canonical paths on ${plan.hostname}`);
        }
        continue;
      }
      rules.push({ alias, canonical, pattern: pathTemplatePattern(plan, alias) });
      byHost.set(plan.hostname, rules);
    }
  }
  return byHost;
}

const ALIAS_RULES = aliasRules(listExecutionPlans());

/** Canonical path for an exact alias on this host, or null. */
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
 * Rewrite an exact alias onto its canonical plan path. Method and
 * Upgrade stay on the request, so plan matching still rejects the wrong combination.
 */
export function canonicalIngressRequest(request: Request): Request {
  const url = new URL(request.url);
  const canonical = canonicalAliasPath(url.hostname, url.pathname);
  if (!canonical) return request;
  url.pathname = canonical;
  return new Request(url, request);
}

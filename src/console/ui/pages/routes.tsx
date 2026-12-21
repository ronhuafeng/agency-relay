import {Verification} from "../verification";
import { formatNumber, formatOperatorInstantOrDash } from "../../format";
import { VisibleRowFilter } from "../chrome";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Table,TableHeader,TableBody,TableRow,TableHead,TableCell } from "../components/table";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../components/tabs";
import { useEnhanced } from "../use-enhanced";
import { initializeVisibleRowFilters, rowFilterMatches } from "../../client/filters";
import { routeUpstreamAnchor } from "../../sections";
import { PathSegments } from "../path-segments";

import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../../../plans/upstreams";
import type { CapabilityEvidence } from "../../capabilities";
import { adminHref } from "../href";

/** One Execution Plan, projected by the server from the plan catalogue, which stays out of the browser bundle. */
export interface RouteRow {
  /** What the route's last ok outcome shows: HTTP acceptance, or a recorded result. */
  readonly okEvidence: "http_acceptance" | "recorded_result";
  readonly grant: string;
  readonly id: string;
  /** The operation family this route belongs to, as the upstream reference names it. */
  readonly family: string;
  readonly hostname: string;
  readonly method: string;
  readonly transport: "http" | "websocket";
  readonly path: string;
  /** Other paths on the same host that reach this route. */
  readonly aliases: readonly string[];
  readonly personalOnly: boolean;
  readonly evidence?: CapabilityEvidence;
  readonly upstream: UpstreamId;
  /** Upstream path template; the origin is the upstream's. */
  readonly upstreamPath: string;
  readonly egress: UpstreamEgress;
  readonly grantLabel: string;
  readonly slotLabel: string;
  readonly last_success_at: string | null;
  readonly last_failure_at: string | null;
}

const EVIDENCE_LABEL: Record<CapabilityEvidence, string> = { tested: "已实测", unverified: "未实测", exploratory: "探索中" };
const EVIDENCE_TONE: Record<CapabilityEvidence, string> = { tested: "ok", unverified: "neutral", exploratory: "warn" };
const EGRESS_LABEL: Record<UpstreamEgress, string> = { proxy: "经出口代理", direct: "Worker 直连" };

function methodLabel(route: RouteRow): string {
  return route.transport === "websocket" ? "WebSocket" : route.method;
}

function healthOf(route: RouteRow): "ok" | "warn" | "neutral" {
  if (route.last_failure_at && (!route.last_success_at || route.last_failure_at > route.last_success_at)) return "warn";
  if (route.last_success_at) return "ok";
  return "neutral";
}

function healthLabel(health: "ok" | "warn" | "neutral", okEvidence: RouteRow["okEvidence"]): string {
  if (health === "ok") return okEvidence === "http_acceptance" ? "HTTP 已接受" : "最近记录成功";
  if (health === "warn") return "最近失败";
  return "尚无记录";
}

function RouteFacts({route}: {route: RouteRow}) {
  return <>
    <p><strong className="route-family">{route.family}</strong><code className="route-path" data-route-path="">{methodLabel(route)} <PathSegments path={route.path}/></code><span className="record-subline">{route.hostname}</span></p>
    <dl className="admin-facts">
      <div data-route-fact="last-failure"><dt>最近失败</dt><dd><time dateTime={route.last_failure_at ?? undefined} title={route.last_failure_at ?? undefined}>{formatOperatorInstantOrDash(route.last_failure_at)}</time></dd></div>
      <div data-route-fact="last-success"><dt>{route.okEvidence === "http_acceptance" ? "最近 HTTP 接受" : "最近记录成功"}</dt><dd><time dateTime={route.last_success_at ?? undefined} title={route.last_success_at ?? undefined}>{formatOperatorInstantOrDash(route.last_success_at)}</time></dd></div>
      <div data-route-fact="grant"><dt>需要的授权</dt><dd>{route.grantLabel}{route.personalOnly && <span className="record-subline" data-route-personal-only="">仅限个人连接</span>}<code className="record-subline">{route.grant}</code></dd></div>
      <div data-route-fact="slot"><dt>上游连接类型</dt><dd>{route.slotLabel}</dd></div>
      <div data-route-fact="upstream-path"><dt>上游路径</dt><dd><code className="route-path" data-route-upstream-path=""><PathSegments path={route.upstreamPath}/></code><span className="record-subline">{UPSTREAMS[route.upstream].origin}</span></dd></div>
      <div data-route-fact="egress"><dt>出口</dt><dd data-route-egress={route.egress}>{EGRESS_LABEL[route.egress]}</dd></div>
      {route.evidence && <div data-route-fact="evidence"><dt>能力实测</dt><dd data-route-evidence={route.evidence}>{EVIDENCE_LABEL[route.evidence]}</dd></div>}
      {route.aliases.length > 0 && <div data-route-fact="aliases"><dt>也接受</dt><dd>{route.aliases.map(alias => <code key={alias} className="route-path" data-route-alias=""><PathSegments path={alias}/></code>)}</dd></div>}
    </dl>
    <a className="action-link" data-dashboard-link="" href={adminHref("requests", {audit_plan: route.id}, "request-history")}>查看此路由的请求</a>
    {route.last_failure_at && <a className="action-link" data-dashboard-link="" href={adminHref("requests", {audit_plan: route.id, audit_result: "error"}, "request-history")}>只看失败请求</a>}
  </>;
}

function routeFilterText(route: RouteRow) {
  return [route.family, methodLabel(route), route.path, ...route.aliases, route.grantLabel, healthLabel(healthOf(route), route.okEvidence), route.slotLabel,
    route.personalOnly ? "仅限个人连接" : "", route.evidence ? EVIDENCE_LABEL[route.evidence] : "", EGRESS_LABEL[route.egress],
    formatOperatorInstantOrDash(route.last_failure_at), formatOperatorInstantOrDash(route.last_success_at)].join(" ");
}

/** The templates a client path can fit: the route's own path and every alias. */
function routePaths(route: RouteRow): readonly string[] {
  return [route.path, ...route.aliases];
}

function transportsLabel(routes: readonly RouteRow[]): string {
  const kinds = new Set(routes.map(route => route.transport));
  return [kinds.has("http") ? "HTTP" : "", kinds.has("websocket") ? "WebSocket" : ""].filter(Boolean).join(" 与 ");
}

/** How this upstream's routes leave Agency Relay, stated per egress. */
function egressSummary(routes: readonly RouteRow[]): string {
  const egresses = [...new Set(routes.map(route => route.egress))];
  return egresses.map(egress => `${transportsLabel(routes.filter(route => route.egress === egress))} ${EGRESS_LABEL[egress]}`).join("；") + "。";
}

/** Each surface grant's scope note, and the authority it states (exposed as `data-route-authority`). */
const SURFACE_SCOPE: Readonly<Record<string, { readonly authority: string; readonly note: string }>> = {
  "surface:codex": { authority: "acceptance-only", note: "HTTP 已接受表示上游已接收请求。任务是否完成，请在客户端核对终态。" },
  "surface:xai": { authority: "team-shared", note: "需要账号对所绑定连接的 xAI 授权。上游资源由同一团队共享。" },
  "surface:grok": { authority: "owner-checked", note: "仅规定的文件和视频操作按账号检查资源归属。" }
};

function RouteList({ upstream, routes, tabbed = false }: { readonly upstream: UpstreamId; readonly routes: readonly RouteRow[]; readonly tabbed?: boolean }) {
  const headingId = routeUpstreamAnchor(upstream);
  const enhanced = useEnhanced();
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = routes.filter(route => rowFilterMatches(routeFilterText(route).normalize("NFKC").toLocaleLowerCase(), routePaths(route), query));
  const lastFailure = visible.filter(route => healthOf(route) === "warn").sort((a, b) =>
    (b.last_failure_at ?? "").localeCompare(a.last_failure_at ?? ""))[0];
  const active = visible.find(route => route.id === chosen) ?? lastFailure ?? visible[0];
  const inspectorId = `route-inspector-${upstream}`;
  const label = UPSTREAMS[upstream].label;
  // One scope note per ingress service on this upstream, named when several share it.
  const services = [...new Map(routes.map(route => [route.grant, route.grantLabel])).entries()];
  return (
    <section className="panel surface-host" data-route-upstream={upstream} aria-labelledby={headingId}>
      <div className="panel-head">
        <div className="route-host-identity"><h2 id={headingId} className={tabbed ? "sr-only" : undefined}>{label}</h2><code>{UPSTREAMS[upstream].origin}</code><span data-route-egress-summary="">{services.length === 1 ? `${services[0]![1]} · ` : ""}{egressSummary(routes)}</span></div>
      </div>
      <Verification upstream={upstream}/>
      {services.map(([grant, service]) =>
        <p key={grant} className="field-help" data-route-scope={grant} data-route-authority={SURFACE_SCOPE[grant]?.authority}>{services.length > 1 ? `${service}：` : ""}{SURFACE_SCOPE[grant]?.note}</p>)}
      <div className="route-inspection-grid" onInput={event => {
        if (event.target instanceof HTMLInputElement && event.target.matches("[data-visible-row-filter-input]")) {
          setQuery(event.target.value.trim().normalize("NFKC").toLocaleLowerCase());
        }
      }}>
      <VisibleRowFilter label={`${label} 的路由`} placeholder="过滤路由" countLabel={`${formatNumber(routes.length)} 条`} rowCount={routes.length} shownRowsOnly hideCount>
        <div className="route-table"><Table scrollLabel={`${label} 的路由`} role="table" aria-label={`${label} 的路由`}><TableHeader role="rowgroup"><TableRow role="row"><TableHead scope="col">方法</TableHead><TableHead scope="col">接口与路径</TableHead>{services.length > 1 && <TableHead scope="col">服务</TableHead>}<TableHead scope="col">最近结果</TableHead><TableHead scope="col" className="route-info-cell"><span className="sr-only">详情</span></TableHead></TableRow></TableHeader><TableBody role="rowgroup">
          {routes.map((route) => {
            const health = healthOf(route);
            return (
              <TableRow role="row" key={route.id} data-route-id={route.id} data-route-health={health} data-filter-text={routeFilterText(route)} data-filter-paths={routePaths(route).join(" ")} data-inspected={enhanced && route.id === active?.id ? "true" : undefined}>
                <TableCell role="cell" className="route-method-cell"><code className="route-method" data-route-transport={route.transport}>{methodLabel(route)}</code></TableCell>
                <TableCell role="cell" className="route-path-cell">
                  <span className="route-native-path"><span className="route-family">{route.family}</span><code className="route-path" data-route-path=""><PathSegments path={route.path}/></code></span>
                  {enhanced && <button type="button" className="route-inspect-path" aria-label={`查看 ${methodLabel(route)} ${route.path} 的详情`} aria-pressed={route.id === active?.id} aria-controls={inspectorId} onClick={() => setChosen(route.id)}><span className="route-family">{route.family}</span><code className="route-path"><PathSegments path={route.path}/></code></button>}
                  {route.aliases.length > 0 && <span className="record-subline route-aliases" data-route-aliases=""><span>也接受</span><span>{route.aliases.map(alias => <code key={alias} data-route-alias=""><PathSegments path={alias}/></code>)}</span></span>}
                  {(route.personalOnly || (route.evidence && route.evidence !== "tested")) && <span className="route-markers" data-route-markers="">
                    {route.personalOnly && <Badge className="tone-badge" data-route-personal-only="">仅限个人连接</Badge>}
                    {route.evidence && route.evidence !== "tested" && <Badge className={`tone-badge tone-${EVIDENCE_TONE[route.evidence]}`} data-route-evidence={route.evidence}>{EVIDENCE_LABEL[route.evidence]}</Badge>}
                  </span>}
                </TableCell>
                {services.length > 1 && <TableCell role="cell" className="route-service-cell">{route.grantLabel}</TableCell>}
                <TableCell role="cell" className="route-result-cell">{health === "neutral"
                  ? <span className="route-no-result" data-route-health={health}>{healthLabel(health, route.okEvidence)}</span>
                  : <Badge className={`tone-badge tone-${health === "warn" ? "bad" : health}`} data-route-health={health}>{healthLabel(health, route.okEvidence)}</Badge>}</TableCell>
                <TableCell role="cell" className="route-info-cell"><InfoPopover id={`route-info-${upstream}-${encodeURIComponent(route.id)}`} label="请求与授权详情" iconOnly>
                  <RouteFacts route={route}/>
                </InfoPopover></TableCell>
              </TableRow>
            );
          })}
        </TableBody></Table></div>
      </VisibleRowFilter>
      {enhanced && active && <aside id={inspectorId} className="route-inspector" aria-label="所选路由详情" data-inspected-route={active.id}>
        <h3>请求与授权详情</h3><RouteFacts route={active}/>
      </aside>}
      </div>
    </section>
  );
}

/** Upstreams in their declared order (the same order as the return anchors), each with its routes. */
function byUpstream(routes: readonly RouteRow[]): ReadonlyMap<UpstreamId, readonly RouteRow[]> {
  const order = Object.keys(UPSTREAMS);
  const groups = new Map<UpstreamId, RouteRow[]>();
  for (const route of [...routes].sort((a, b) => order.indexOf(a.upstream) - order.indexOf(b.upstream))) {
    const list = groups.get(route.upstream) ?? [];
    list.push(route);
    groups.set(route.upstream, list);
  }
  return groups;
}

export function RoutesView({ routes }: { readonly routes: readonly RouteRow[] }) {
  const enhanced = useEnhanced();
  const [selected, setSelected] = useState(""); const root = useRef<HTMLElement | null>(null);
  useEffect(() => {if (root.current) initializeVisibleRowFilters(root.current);}, []);
  const groups = byUpstream(routes);
  const upstreams = [...groups.keys()];
  useLayoutEffect(() => {
    const restore = (): void => {
      const match = upstreams.find(upstream => location.hash === `#${routeUpstreamAnchor(upstream)}`);
      setSelected(match ?? upstreams[0] ?? "");
    };
    restore(); window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [upstreams.join("|")]);
  const active = upstreams.find(upstream => upstream === selected) ?? upstreams[0];
  if (upstreams.length > 1) return <section data-route-ready={enhanced ? "true" : undefined} ref={root} aria-label="路由" className="route-catalog" data-routes-grouped="upstream" data-view-role="routes"><Tabs value={active} onValueChange={upstream => {setSelected(upstream); history.replaceState(history.state,"",`#${routeUpstreamAnchor(upstream as UpstreamId)}`);}}><TabsList variant="line" aria-label="上游服务">{upstreams.map(upstream => <TabsTrigger key={upstream} value={upstream} asChild><a href={`#${routeUpstreamAnchor(upstream)}`} onClick={event => event.preventDefault()}>{UPSTREAMS[upstream].label}</a></TabsTrigger>)}</TabsList>{upstreams.map(upstream=><TabsContent key={upstream} value={upstream} forceMount><RouteList upstream={upstream} routes={groups.get(upstream) ?? []} tabbed/></TabsContent>)}</Tabs><noscript><span className="route-native-fallback" /></noscript></section>;
  return (
    <section ref={root} data-route-ready={enhanced ? "true" : undefined} aria-label="路由" className="view-stack route-catalog" data-routes-grouped="upstream" data-view-role="routes">
      {upstreams.length === 0
        ? <p className="empty">还没有路由。</p>
        : upstreams.map(upstream => <RouteList key={upstream} upstream={upstream} routes={groups.get(upstream) ?? []} />)}
    </section>
  );
}

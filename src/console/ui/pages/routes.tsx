import { formatNumber, formatOperatorInstantOrDash, presentText } from "../../format";
import { VisibleRowFilter } from "../chrome";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Table,TableHeader,TableBody,TableRow,TableHead,TableCell } from "../components/table";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../components/tabs";
import { useEnhanced } from "../use-enhanced";
import { initializeVisibleRowFilters } from "../../client/filters";

import type { IngressProtocol } from "../../../plans/execution-plans";

export interface RouteRow {
  readonly protocol?: IngressProtocol;
  readonly grant?: string;
  readonly id: string;
  readonly hostname: string;
  readonly method: string;
  readonly path: string;
  /** Display labels projected by the server from the plan catalogue, which stays out of the browser bundle. */
  readonly grantLabel: string;
  readonly slotLabel: string;
  readonly last_success_at: string | null;
  readonly last_failure_at: string | null;
}

function healthOf(route: RouteRow): "ok" | "warn" | "neutral" {
  if (route.last_failure_at && (!route.last_success_at || route.last_failure_at > route.last_success_at)) return "warn";
  if (route.last_success_at) return "ok";
  return "neutral";
}

function healthLabel(health: "ok" | "warn" | "neutral", protocol: RouteRow["protocol"]): string {
  if (health === "ok") return protocol === "openai/codex" ? "HTTP 已接受" : "最近记录成功";
  if (health === "warn") return "最近失败";
  return "尚无记录";
}

function RouteFacts({route}: {route: RouteRow}) {
  return <>
    <p><code className="route-path">{route.method} {route.path}</code><span className="record-subline">{route.hostname}</span></p>
    <dl className="admin-facts">
      <div><dt>最近失败</dt><dd><time dateTime={route.last_failure_at ?? undefined} title={route.last_failure_at ?? undefined}>{formatOperatorInstantOrDash(route.last_failure_at)}</time></dd></div>
      <div><dt>{route.protocol === "openai/codex" ? "最近 HTTP 接受" : "最近记录成功"}</dt><dd><time dateTime={route.last_success_at ?? undefined} title={route.last_success_at ?? undefined}>{formatOperatorInstantOrDash(route.last_success_at)}</time></dd></div>
      <div><dt>需要的授权</dt><dd>{route.grantLabel}{route.grant && <code className="record-subline">{route.grant}</code>}</dd></div>
      <div><dt>上游连接类型</dt><dd>{route.slotLabel}</dd></div>
    </dl>
    <a className="action-link" data-dashboard-link="" href={`/admin?view=audit&audit_plan=${encodeURIComponent(route.id)}#request-history`}>查看此路由的请求</a>
    {route.last_failure_at && <a className="action-link" data-dashboard-link="" href={`/admin?view=audit&audit_plan=${encodeURIComponent(route.id)}&audit_result=error#request-history`}>只看失败请求</a>}
    {(route.id === "codex.live" || route.id === "codex.audio_transcriptions") &&
      <p>此路径保留传输能力。当前没有经验证的业务完成结果。</p>}
  </>;
}

function routeFilterText(route: RouteRow) {
  return [route.method, route.path, route.grantLabel, healthLabel(healthOf(route), route.protocol), route.slotLabel,
    formatOperatorInstantOrDash(route.last_failure_at), formatOperatorInstantOrDash(route.last_success_at)].join(" ");
}

function RouteList({ hostname, routes, hostIndex, tabbed = false }: { readonly hostname: string; readonly routes: readonly RouteRow[]; readonly hostIndex: number; readonly tabbed?: boolean }) {
  const headingId = `route-host-${hostIndex}-title`;
  const enhanced = useEnhanced();
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visible = routes.filter(route => routeFilterText(route).normalize("NFKC").toLocaleLowerCase().includes(query));
  const lastFailure = visible.filter(route => healthOf(route) === "warn").sort((a, b) =>
    (b.last_failure_at ?? "").localeCompare(a.last_failure_at ?? ""))[0];
  const active = visible.find(route => route.id === chosen) ?? lastFailure ?? visible[0];
  const inspectorId = `route-inspector-${hostIndex}`;
  const protocol = routes[0]?.protocol;
  const scope = protocol === "openai/codex"
    ? "HTTP 已接受表示上游已接收请求。任务是否完成，请在客户端核对终态。"
    : protocol === "xai/api"
      ? "需要账号对所绑定连接的 xAI 授权。上游资源由同一团队共享。"
      : protocol === "xai/grok" ? "仅规定的文件和视频操作按账号检查资源归属。" : null;
  return (
    <section className="panel surface-host" data-surface-hostname={hostname} aria-labelledby={headingId}>
      <div className="panel-head">
        <div className="route-host-identity"><h2 id={headingId} className={tabbed ? "sr-only" : undefined}>{routes[0]?.grantLabel ?? ""}</h2><code>{presentText(hostname)}</code></div>
      </div>
      {scope && <p className="field-help">{scope}</p>}
      <div className="route-inspection-grid" onInput={event => {
        if (event.target instanceof HTMLInputElement && event.target.matches("[data-visible-row-filter-input]")) {
          setQuery(event.target.value.trim().normalize("NFKC").toLocaleLowerCase());
        }
      }}>
      <VisibleRowFilter label={`${hostname} 上的路由`} placeholder="过滤路由" countLabel={`${formatNumber(routes.length)} 条`} rowCount={routes.length} shownRowsOnly hideCount>
        <div className="route-table"><Table scrollLabel={`${hostname} 上的路由`} role="table" aria-label={`${hostname} 上的路由`}><TableHeader role="rowgroup"><TableRow role="row"><TableHead scope="col">方法</TableHead><TableHead scope="col">请求路径</TableHead><TableHead scope="col">服务</TableHead><TableHead scope="col">最近结果</TableHead><TableHead scope="col"><span className="sr-only">详情</span></TableHead></TableRow></TableHeader><TableBody role="rowgroup">
          {routes.map((route) => {
            const health = healthOf(route);
            return (
              <TableRow role="row" key={route.id} data-route-id={route.id} data-route-health={health} data-filter-text={routeFilterText(route)} data-inspected={enhanced && route.id === active?.id ? "true" : undefined}>
                <TableCell role="cell"><code className="route-method">{presentText(route.method)}</code></TableCell><TableCell role="cell"><code className="route-path route-native-path">{presentText(route.path)}</code>{enhanced && <button type="button" className="route-inspect-path" aria-label={`查看 ${route.method} ${route.path} 的详情`} aria-pressed={route.id === active?.id} aria-controls={inspectorId} onClick={() => setChosen(route.id)}><code className="route-path">{presentText(route.path)}</code></button>}</TableCell><TableCell role="cell">{route.grantLabel}</TableCell>
                <TableCell role="cell"><Badge className={`tone-badge tone-${health === "warn" ? "bad" : health}`}>{healthLabel(health, route.protocol)}</Badge></TableCell>
                <TableCell role="cell"><InfoPopover id={`route-info-${hostIndex}-${encodeURIComponent(route.id)}`} label="请求与授权详情" iconOnly>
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

export function readRoutes(value: unknown): readonly RouteRow[] | null {
  if (!Array.isArray(value)) return null;
  const valid = value.every(row => row &&
    ["id", "hostname", "method", "path", "grantLabel", "slotLabel"].every(field => typeof row[field] === "string") &&
    ["last_success_at", "last_failure_at"].every(field => row[field] === null || typeof row[field] === "string") &&
    (row.grant === undefined || typeof row.grant === "string") &&
    (row.protocol === undefined || ["openai/codex", "xai/grok", "xai/api"].includes(row.protocol)));
  return valid ? value : null;
}
export function RoutesView({ routes }: { readonly routes: readonly RouteRow[] }) {
  const enhanced = useEnhanced();
  const [selected, setSelected] = useState(""); const root = useRef<HTMLElement | null>(null);
  useEffect(() => {if (root.current) initializeVisibleRowFilters(root.current);}, []);
  const byHost = new Map<string, RouteRow[]>();
  for (const route of routes) {
    const list = byHost.get(route.hostname) ?? [];
    list.push(route);
    byHost.set(route.hostname, list);
  }
  const hosts = [...byHost.keys()].sort((a, b) => a.localeCompare(b));
  useLayoutEffect(() => {
    const restore = (): void => {const match = /^#route-host-(\d+)-title$/.exec(location.hash); setSelected(hosts[Number(match?.[1] ?? 0)] ?? hosts[0] ?? "");};
    restore(); window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [hosts.join("|")]);
  const active = hosts.includes(selected) ? selected : hosts[0];
  if (hosts.length > 1) return <section data-route-ready={enhanced ? "true" : undefined} ref={root} aria-label="路由" className="route-catalog" data-surfaces-grouped="hostname" data-view-role="routes"><Tabs value={active} onValueChange={host => {setSelected(host); history.replaceState(history.state,"",`#route-host-${hosts.indexOf(host)}-title`);}}><TabsList variant="line" aria-label="路由服务">{hosts.map(host => <TabsTrigger key={host} value={host} asChild><a href={`#route-host-${hosts.indexOf(host)}-title`} onClick={event => event.preventDefault()}>{byHost.get(host)?.[0]?.grantLabel ?? ""}</a></TabsTrigger>)}</TabsList>{hosts.map((hostname,hostIndex)=><TabsContent key={hostname} value={hostname} forceMount><RouteList hostname={hostname} routes={byHost.get(hostname) ?? []} hostIndex={hostIndex} tabbed/></TabsContent>)}</Tabs><noscript><span className="route-native-fallback" /></noscript></section>;
  return (
    <section ref={root} data-route-ready={enhanced ? "true" : undefined} aria-label="路由" className="view-stack route-catalog" data-surfaces-grouped="hostname" data-view-role="routes">
      {hosts.length === 0
        ? <p className="empty">还没有路由。</p>
        : hosts.map((hostname, hostIndex) => <RouteList key={hostname} hostname={hostname} routes={byHost.get(hostname) ?? []} hostIndex={hostIndex} />)}
    </section>
  );
}

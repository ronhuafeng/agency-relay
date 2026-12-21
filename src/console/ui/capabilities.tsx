import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/table";
import { projectSurfaceCapabilityView, type SurfaceCapabilityView } from "../capabilities";
import { listExecutionPlans } from "../../plans/execution-plans";
import { SECTION } from "../sections";

export const capabilityView = projectSurfaceCapabilityView(listExecutionPlans());

export function CapabilityComparison({ model }: { readonly model: { view: SurfaceCapabilityView; routesHref?: string } }) {
  const { view } = model;
  const content = <>
        <div className="surface-capability-authorities" role="list" aria-label="服务权限模型">
          {view.surfaces.map((surface) => (
            <article key={surface.id} role="listitem" data-surface-authority={surface.id} data-access-level={surface.accessLevel}>
              <strong>{surface.label}</strong>
              <span className="capability-authority-label">{surface.authorityLabel}</span>
              <p>{surface.authorityNote}</p>
            </article>
          ))}
        </div>
        <p className="caption">以下是历史样例，不能证明当前连接可用。实际权限取决于密钥、上游账号和模型。已实测表示测试账号完成过所述任务。未实测表示已有路由，尚未确认任务成功。探索中表示订阅能否使用此接口仍未知。横线表示中继尚未接入。</p>
        <div className="surface-capability-table-wrap">
          <Table className="surface-capability-table" aria-label="服务能力比较">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">能力</TableHead>
                {view.surfaces.map((surface) => (
                  <TableHead key={surface.id} scope="col" data-surface-column={surface.id}>
                    <span className="capability-surface-head"><strong>{surface.label}</strong><span>{surface.badge}</span></span>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            {view.groups.map((group) => (
              <TableBody key={group.id} data-capability-group={group.id}>
                <TableRow className="capability-group-row"><TableHead scope="rowgroup" colSpan={4}>{group.label}</TableHead></TableRow>
                {group.rows.map((row) => (
                  <TableRow key={row.id} data-capability-id={row.id}>
                    <TableHead scope="row"><span className="capability-name"><strong>{row.label}</strong><span>{row.description}</span></span></TableHead>
                    {view.surfaces.map((surface) => {
                      const cell = row.cells[surface.id];
                      return (
                        <TableCell key={surface.id} data-surface-cell={surface.id} data-capability-state={cell.state} data-capability-evidence={cell.evidence}>
                          <span className="capability-mobile-surface">{surface.label}</span>
                          {cell.state === "not_available"
                            ? <span className="capability-state" aria-label={cell.label}>—</span>
                            : <span className="capability-state">{cell.label}</span>}
                          {cell.routes.some(route => route.personalOnly) && <span className="capability-detail" data-route-personal-only="">仅限个人连接</span>}
                          {cell.detail === undefined ? null : <span className="capability-detail">{cell.detail}</span>}
                          {cell.routes.length > 0 && <details className="capability-paths">
                            <summary aria-label={`${surface.label} · ${row.label}接口`}>接口 · {cell.routes.length}</summary>
                            {cell.routes.map(route => <code key={route.sourcePlanId}>{route.transport === "websocket" ? "WS" : route.method} {route.path}</code>)}
                          </details>}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            ))}
          </Table>
        </div>
        {model.routesHref && <a className="action-link" href={model.routesHref} data-dashboard-link="">查看路由</a>}
  </>;
  return <details id={SECTION.capabilities} className="surface-capability-view" data-surface-capability-view="true"><summary><strong>比较客户端能力</strong><small>ChatGPT · Grok · xAI API</small></summary><div className="surface-capability-body">{content}</div></details>;
}

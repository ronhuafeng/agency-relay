import {FileText, Shapes} from "lucide-react";
import type {RuntimeMemberModel} from "../../../runtime/oauth";
import {Button} from "../components/button";
import {Badge} from "../components/badge";
import {Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from "../components/table";
import {TaskLink} from "../chrome";
import {ConfirmationFallback} from "../fields";
import {Field} from "../fields";
import {formatNumber,formatOperatorInstant} from "../../format";
import {runtimeClientRevokeHref,runtimeMemberHref,type RuntimeMemberSection,type RuntimeSection} from "../../runtime-location";
import {adminHref,runtimeAdminHref} from "../href";
import {Icon} from "../icon";
import {StateWord} from "../state-word";
import {TimelineList} from "../timeline-list";
import type {ToolListModel,ToolObjectModel} from "../../dashboard-data";
import {ObjectCrumb} from "../people-parts";
import type {RuntimeAdminModel} from "../../../runtime/console";
import {larkHostedTools,larkToolGroups,larkToolsByName} from "../../../runtime/connectors/lark-doc/profile";
import {FeishuChangeSummary,NativeFeishuToolTree,type FeishuGroup} from "../feishu-tool-tree";
import {feishuToolChanges} from "../../feishu-tool-changes";
import {larkPermissionMessage} from "../../../runtime/connectors/lark-doc/permissions";

export {runtimeMemberHref};
const installationState={enabled:"已启用",disabled:"已停用",retired:"已退役"};
type MemberInstallation = RuntimeMemberModel["installations"][number];
function readyForLogin(installation: MemberInstallation) {
  return installation.state === "enabled" && installation.phase === "ready" && installation.credential_ready;
}

type MemberConsent = RuntimeMemberModel["consents"][number];

function currentConsent(client: MemberConsent, tool: MemberInstallation) {
  return client.scope === "runtime.use" && client.resource === tool.resource
    && client.authority_revision === tool.authority_revision && client.access_revision === tool.access_revision;
}

const CONSENT_WARNINGS = {
  "access-revoked": "已无组织权限，后续调用被拒绝",
  retired: "服务已退役，此授权无法调用服务",
  disabled: "服务已停用，此授权当前无法调用服务",
  unavailable: "服务暂不可调用，请联系管理员",
  reauthorize: "服务权限已变更，需要重新授权",
  "feishu-required": "请先连接飞书账号",
  "feishu-app-required": "等待管理员配置飞书应用"
} as const;

/** Why a recorded client consent cannot call the service now; rendered as `data-consent-warning`. */
function consentWarning(client: MemberConsent, tool?: MemberInstallation): keyof typeof CONSENT_WARNINGS | null {
  if (!tool) return "access-revoked";
  if (tool.state === "retired") return "retired";
  if (tool.state === "disabled") return "disabled";
  if (!readyForLogin(tool)) return "unavailable";
  if (!currentConsent(client, tool)) return "reauthorize";
  if (tool.personal_feishu === "required") return "feishu-required";
  if (tool.personal_feishu === "app_required") return "feishu-app-required";
  return null;
}

function ClientConsents({clients, installation, memberEmail, selectedConsent}: {
  readonly selectedConsent?: string|null;
  readonly memberEmail: string;
  readonly clients: readonly MemberConsent[];
  readonly installation?: MemberInstallation;
}) {
  const heading = installation ? "客户端授权" : "其他授权";
  return <section className="runtime-member-panel" aria-label={heading}>
    <header className="section-task">
      <h2>{heading} {clients.length > 0 && <span className="caption">（{clients.length}）</span>}</h2>
      {installation && clients.length > 0 && readyForLogin(installation) && installation.personal_feishu !== "app_required" &&
        <a href={runtimeMemberHref(installation.id)}>接入新客户端<Icon name="arrow"/></a>}
    </header>
    {selectedConsent && !clients.some(item=>item.id===selectedConsent) && <p role="alert" data-consent-missing={selectedConsent}>未找到这项授权。请核对下方当前记录。</p>}
    {!clients.length ? <p>尚无客户端授权。{installation && readyForLogin(installation)
      ? <a href={runtimeMemberHref(installation.id)}>查看接入配置</a> : null}</p> : <>
      {!installation && <p className="caption">你已失去这些工具的使用权限，仍可撤销原有授权。</p>}
      <ul className="runtime-client-list" aria-label="已记录的客户端授权">
        {[...clients].sort((a,b)=>Number(b.id===selectedConsent)-Number(a.id===selectedConsent)).map(client => {
          const warning = consentWarning(client, installation);
          const others = clients.filter(item => item !== client && item.client_name === client.client_name);
          const shortId = client.client_id.slice(0, 8);
          const identifier = others.some(item => item.client_id.startsWith(shortId)) ? client.client_id : shortId;
          const message = `撤销 ${client.client_name}（${identifier}）的客户端授权？`;
          const details = `成员 ${memberEmail}。注册标识 ${client.client_id}。服务 ${client.resource}。此客户端的后续请求将被拒绝。其他客户端的授权不变。`;
          return <li key={client.id}>
            <details className="runtime-client" open={client.id===selectedConsent}>
              <summary>
                <span className="runtime-client-label">
                  <strong>{client.client_name}</strong>
                  {others.length > 0 && <code className="runtime-client-id">{identifier}</code>}
                  {!installation && <span className="record-subline">{client.resource}</span>}
                  {warning && <span className="record-subline" data-consent-warning={warning}>{CONSENT_WARNINGS[warning]}</span>}
                  {others.length>0 && <span className="record-subline">授权于 {formatOperatorInstant(client.created_at,"second")}</span>}
                  <time className="record-subline" dateTime={client.expires_at}>{client.expires_at.slice(0, 10)} 到期（UTC）</time>
                </span>
                <span className="runtime-client-toggle">管理<Icon name="expand"/></span>
              </summary>
              <div className="runtime-client-management">
                <dl>
                  <div><dt>服务地址</dt><dd><code>{client.resource}</code></dd></div>
                  <div><dt>注册标识</dt><dd><code>{client.client_id}</code></dd></div>
                  <div><dt>授权时间</dt><dd>{formatOperatorInstant(client.created_at,"second")}</dd></div>
                  <div><dt>到期时间</dt><dd>{formatOperatorInstant(client.expires_at,"second")}</dd></div>
                </dl>
                <form className="member-form" method="post"
                  action={runtimeClientRevokeHref(client.id)} data-confirmation={message} data-confirmation-details={details}>
                  <input type="hidden" name="installation" value={client.installation}/><input type="hidden" name="confirm" value="1"/>
                  <ConfirmationFallback message={message} details={details}/><Button type="submit" variant="outline">撤销授权</Button>
                </form>
              </div>
            </details>
          </li>;
        })}
      </ul>
      {installation && readyForLogin(installation) && clients.some(client => !currentConsent(client, installation)) &&
        <a href={runtimeMemberHref(installation.id)}>查看接入配置，重新授权</a>}
      {installation && <p className="caption">这里只显示授权记录，未检查客户端凭据。退出浏览器不会撤销授权。</p>}
    </>}
  </section>;
}

const memberSections = [
  ["configuration", "接入配置"], ["clients", "客户端授权"], ["diagnostics", "诊断"]
] as const;

function serviceEntry(tool: MemberInstallation, clients: readonly MemberConsent[]) {
  const config = runtimeMemberHref(tool.id);
  // `state` (and `stale`) are the stable `data-tool-state` / `data-stale-grants` hooks; status and action are copy.
  if (tool.state === "retired") return {state: "retired", stale: 0, status: "已退役", action: "查看详情", href: config};
  if (!readyForLogin(tool)) return {
    state: tool.state === "disabled" ? "disabled" : "unavailable", stale: 0,
    status: tool.state === "disabled" ? "服务已停用" : "暂不可用，请联系管理员",
    action: "查看原因", href: config
  };
  if (tool.personal_feishu === "app_required") return {state: "feishu-app-required", stale: 0, status: "等待管理员配置飞书应用", action: "查看原因", href: config};
  if (tool.personal_feishu === "required") return {state: "feishu-required", stale: 0, status: clients.length ? "尚未连接飞书账号。已有客户端授权仍需此步骤" : "先连接飞书账号，再授权客户端", action: "连接飞书", href: config};
  if (!clients.length) return {state: tool.personal_feishu === "connected" ? "feishu-connected" : "no-clients", stale: 0, status: tool.personal_feishu === "connected" ? "飞书账号已连接" : "尚无客户端授权", action: "接入工具", href: config};
  const stale = clients.filter(client => !currentConsent(client, tool)).length;
  return {
    state: stale ? "stale-grants" : tool.personal_feishu === "connected" ? "feishu-connected" : "granted", stale,
    status: stale ? `${stale} 项授权需更新` : tool.personal_feishu === "connected" ? "飞书账号已连接" : "",
    action: "管理授权", href: runtimeMemberHref(tool.id, "clients")
  };
}

function RuntimeServiceList({model,memberEmail}: {readonly model: RuntimeMemberModel;readonly memberEmail:string}) {
  const other = model.consents.filter(client => !model.installations.some(tool => tool.id === client.installation));
  const clientsByName = new Map<string,MemberInstallation[]>();
  for (const tool of model.installations) {
    for (const name of new Set(model.consents.filter(item=>item.installation===tool.id).map(item=>item.client_name))) {
      clientsByName.set(name,[...(clientsByName.get(name)??[]),tool]);
    }
  }
  return <section className="runtime-collection" aria-label="工具" id="runtime-installations">
    <div className="tool-directory">
    <section aria-label="按工具接入">
    {model.installations.length ?
      <ul className="runtime-service-list" aria-label="我的工具">
        {model.installations.map(tool => {
          const clients = model.consents.filter(client => client.installation === tool.id);
          const entry = serviceEntry(tool, clients);
          const names = [...new Set(clients.map(client=>client.client_name))];
          const description = tool.personal_feishu ? "在客户端使用飞书文档" : "在客户端使用团队设计工具";
          const connected = entry.href===runtimeMemberHref(tool.id,"clients");
          const Glyph = tool.personal_feishu ? FileText : Shapes;
          return <li className="runtime-service-item" key={tool.id}>
            <a href={entry.href}>
              <span className="runtime-service-icon" data-kind={tool.personal_feishu ? "document" : "design"}><Glyph aria-hidden="true"/></span>
              <span className="runtime-service-copy">
                <strong>{tool.label}{model.installations.some(item => item.id !== tool.id && item.label === tool.label) && <small>（{tool.id}）</small>}</strong>
                <span className="tool-state" data-tool-state={entry.state} data-stale-grants={entry.stale || undefined}>{entry.status || description}</span>
                {connected && <span className="caption">{names.slice(0,2).join("、")}{names.length>2?" 等":""} · {clients.length} 项客户端授权，尚未验证可用性</span>}
              </span>
              <span className="runtime-service-action">{entry.action}<Icon name="arrow"/></span>
            </a>
          </li>;
        })}
      </ul> : <p className="empty" data-empty="runtime-tools">目前没有获准使用的工具服务。请联系管理员；重复登录不会增加权限。</p>}
    </section>
    {model.consents.length-other.length>1 && <section className="client-directory-links" aria-label="按客户端查看授权">
      <h2>客户端授权</h2>
      {[...clientsByName].map(([name,tools])=><div key={name}><strong>{name}</strong>
        {tools.flatMap(tool=>{
          const matches=model.consents.filter(item=>item.installation===tool.id && item.client_name===name);
          return matches.map(client=>{
            const prefix=client.client_id.slice(0,8);
            const id=matches.some(other=>other!==client && other.client_id.startsWith(prefix)) ? client.client_id : prefix;
            return <a href={runtimeMemberHref(tool.id,"clients",client.id)} key={client.id}>
              {tool.label}{tools.some(item=>item.label===tool.label && item.id!==tool.id) && `（${tool.id}）`}
              {matches.length>1 && <code>{id}</code>}<Icon name="arrow"/>
            </a>;
          });
        })}
      </div>)}
    </section>}
    </div>
    {other.length > 0 && <ClientConsents clients={other} memberEmail={memberEmail}/>}
  </section>;
}

function FeishuAccountActions({installation,memberEmail}: {readonly installation: MemberInstallation;readonly memberEmail:string}) {
  const action = `/runtime/feishu-user/${encodeURIComponent(installation.id)}`;
  if (installation.personal_feishu === "app_required") return <p id="feishu-account" className="runtime-member-panel">请联系组织管理员核对飞书应用配置。</p>;
  if (!installation.personal_feishu) return null;
  if (installation.personal_feishu === "connected") return <section className="runtime-member-panel" id="feishu-account" aria-labelledby="runtime-feishu-account-title">
    <h2 id="runtime-feishu-account-title">我的飞书账号</h2>
    <p>{memberEmail} · 已连接</p>
    <p>Relay 会在调用时刷新令牌。需要新增权限时，可更新授权。</p>
    <form className="runtime-feishu-actions" method="post" action={`${action}/connect`}>
      <Button type="submit" variant="outline">更新飞书授权</Button>
      <Button type="submit" variant="outline" formAction={`${action}/disconnect`}>断开飞书账号</Button>
    </form>
  </section>;
  return <section id="feishu-account" className="runtime-member-panel" aria-labelledby="runtime-feishu-connect-title">
    <h2 id="runtime-feishu-connect-title">连接飞书账号</h2>
    <p>请连接与 {memberEmail} 匹配的飞书账号。Relay 使用你的成员身份执行已获准的工具。</p>
    <form className="runtime-feishu-actions" method="post" action={`${action}/connect`}><Button type="submit">连接飞书账号</Button></form>
  </section>;
}

function RuntimeSnippet({text, label}: {readonly text: string; readonly label: string}) {
  return <div data-runtime-snippet="">
    <div className="runtime-member-snippet">
      <pre><code>{text}</code></pre>
      <Button type="button" variant="outline" data-runtime-copy="" hidden>{label}</Button>
    </div>
    <span role="status" className="caption" />
  </div>;
}

function RuntimeMemberConfiguration({installation, ready, memberEmail}: {readonly installation: MemberInstallation; readonly ready: boolean; readonly memberEmail:string}) {
  if (installation.state === "retired") return <section className="runtime-member-panel" aria-label="原有 Codex 配置">
    <h2>原有 Codex 配置</h2>
    <p>如果已配置此服务，可以从 Codex 配置文件中移除 <code>[mcp_servers.{installation.id}]</code> 条目。</p>
    <p className="caption">原服务地址 <code>{installation.resource}</code></p>
  </section>;
  return <>
    {ready && installation.personal_feishu !== "connected" ? <FeishuAccountActions installation={installation} memberEmail={memberEmail} /> : null}
    {ready && installation.personal_feishu!=="app_required" && <section className="runtime-member-panel" aria-label="MCP 服务地址">
      <h2>接入支持远程 MCP 的客户端</h2>
      <p>在客户端添加以下服务地址，按提示登录并核对授权对象。已添加过的客户端，选择重新连接即可。</p>
      <div data-runtime-snippet="">
        <div className="runtime-member-snippet">
          <code>{installation.resource}</code>
          <Button type="button" variant="outline" data-runtime-copy="" hidden>复制地址</Button>
        </div>
        <span role="status" className="caption"/>
      </div>
    </section>}
    <section className="runtime-member-panel" aria-label="Codex MCP 配置">
      <h2>配置 Codex</h2>
      <ol className="runtime-setup-steps">
        <li><strong>合并 MCP 配置</strong>
          <p>合并到 <code>~/.codex/config.toml</code> 或受信任项目的 <code>.codex/config.toml</code>，保留已有配置。</p>
          <RuntimeSnippet label="复制配置" text={`[mcp_servers.${installation.id}]\nurl = ${JSON.stringify(installation.resource)}\n`} />
        </li>
        <li><strong>在终端授权</strong>
          <p data-login-ready={ready ? "true" : "false"}>{ready ? "在终端运行命令，并在授权页核对客户端、服务和权限。" : "服务恢复可用后，再在终端授权。"}</p>
          <RuntimeSnippet label="复制命令" text={`codex mcp login ${installation.id}`} />
        </li>
      </ol>
      <p className="caption">已验证 Codex CLI 0.164.0。配置文件本身不授予使用权限。本地 OAuth token 是敏感凭据，由客户端保存，请勿提交或共享。</p>
      <p className="caption">{installation.personal_feishu ? "管理员调整工具后，请在客户端刷新工具列表。遇到权限错误时，请在诊断中查看缺少的应用权限、成员权限或资源权限。" : "使用的是组织共享上游账号。工具可能读取或修改共享资源，Agency Relay 不提供工具级只读或对象隔离。"}</p>
    </section>
    {ready && installation.personal_feishu === "connected" ? <FeishuAccountActions installation={installation} memberEmail={memberEmail} /> : null}
  </>;
}

type MemberRejection = RuntimeMemberModel["rejections"][number];
const clientLabel = (rejection: MemberRejection) => rejection.client_name ? `客户端「${rejection.client_name}」` : "客户端";
const RECONNECT_STEP = "在客户端中打开这个连接，选择重新连接，按提示登录并在授权确认页选择允许。";
/** Each refusal Relay records, in the member's words: what happened and what to do next. */
function rejectionCopy(rejection: MemberRejection): {readonly title: string; readonly detail: string; readonly next: string} {
  switch (rejection.reason) {
  case "family_ended": return {title: "授权已满 30 天到期。", detail: `${clientLabel(rejection)}的旧授权不能再使用，也不会自动续期。`, next: RECONNECT_STEP};
  case "authority_changed": return {title: "使用权限已变更。", detail: `你的使用资格或这项服务的配置已变更，${clientLabel(rejection)}的旧授权已失效。`, next: RECONNECT_STEP};
  case "authority_missing": return {title: "你目前没有这项服务的使用权限。", detail: `${clientLabel(rejection)}的授权已失效。`, next: "请联系组织管理员开通后，再在客户端重新连接。"};
  case "capacity_reached": return {title: "同时进行的请求超过上限。", detail: "每位成员在这项服务上最多同时进行 4 个请求，整个服务最多 16 个。", next: "等正在进行的请求结束后再试。授权仍然有效，不需要重新连接。"};
  }
}
/** A refusal that only a new authorization in the client can clear. */
const needsReconnect = (rejection: MemberRejection) => rejection.reason !== "capacity_reached";

function RuntimeReconnect({installation, rejection, section}: {readonly installation: MemberInstallation; readonly rejection: MemberRejection; readonly section: RuntimeMemberSection}) {
  return <section className="runtime-recovery" aria-labelledby="runtime-reconnect-title" data-runtime-reconnect={rejection.reason}>
    <p id="runtime-reconnect-title" className="runtime-recovery-title"><Icon name="refresh" />需要重新连接</p>
    <p>{rejection.reason === "family_ended" ? `${clientLabel(rejection)}的授权已到期。` : `你的使用权限或这项服务的配置已变更，${clientLabel(rejection)}的旧授权已失效。`}在客户端里重新连接即可，不需要删除后重新添加。</p>
    {section !== "diagnostics" ? <a href={runtimeMemberHref(installation.id, "diagnostics")}>查看诊断</a> : null}
  </section>;
}

function RuntimeMemberDiagnostics({model, installation}: {readonly model: RuntimeMemberModel; readonly installation: MemberInstallation}) {
  const fact = model.activity.find(row => row.installation === installation.id);
  const rejection = model.rejections.find(row => row.installation === installation.id && (!fact || row.rejected_at >= fact.finished_at));
  const copy = rejection ? rejectionCopy(rejection) : null;
  const retired = installation.state === "retired";
  return <>
    {!retired && !!fact?.feishu_permissions?.length ? <section className="runtime-permission-resolution" aria-label="权限处理">
      <h2>权限处理</h2>
      <ul aria-label="飞书权限提示">{fact.feishu_permissions.map(notice =>
        <li key={`${notice.tool}:${notice.kind}:${notice.identity??""}`} data-feishu-resolution={notice.kind}>
          {larkPermissionMessage(notice)}
          {notice.kind==="app_scope" ? <> <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">打开飞书开放平台</a></> : null}
          {notice.kind==="member_scope" && readyForLogin(installation) ? <> <a href={runtimeMemberHref(installation.id)+"#feishu-account"}>查看我的飞书授权</a></> : null}
        </li>)}</ul>
    </section> : null}
    <section className="runtime-member-panel" aria-label="最近传输">
    <h2>最近传输</h2>
    <p><code>{installation.resource}</code></p>
    {rejection && copy ? <div className="runtime-rejection" data-runtime-rejection={rejection.reason}>
      <p><StateWord tone="warn" label="Relay 已拒绝" /> <time dateTime={rejection.rejected_at}>{formatOperatorInstant(rejection.rejected_at,"second")}</time> · 未向上游发送</p>
      <p><strong>{copy.title}</strong>{copy.detail}</p>
      <p>{copy.next}</p>
    </div> : null}
    {fact && rejection ? <div className="runtime-previous-transfer">
      <p className="caption" data-upstream-status={fact.attempted ? fact.upstream_status ?? "unrecorded" : "not-sent"} data-transfer-terminal={fact.terminal}>上一次传输 · <time dateTime={fact.finished_at}>{formatOperatorInstant(fact.finished_at,"second")}</time> · {fact.attempted ? `上游 HTTP ${fact.upstream_status ?? "未记录"}` : "未向上游发送"} · {fact.terminal === "completed" ? "传输结束" : fact.terminal === "cancelled" ? "传输取消" : "传输异常"}</p>
      <p className="caption">时长 {formatNumber(fact.duration_ms)} ms · 请求已观测 {formatNumber(fact.request_bytes_observed)} bytes · 响应已观测 {formatNumber(fact.response_bytes_observed)} bytes</p>
    </div> : fact ? <>
      <p data-upstream-status={fact.attempted ? fact.upstream_status ?? "unrecorded" : "not-sent"} data-transfer-terminal={fact.terminal}><time dateTime={fact.finished_at}>{formatOperatorInstant(fact.finished_at,"second")}</time> · {fact.attempted ? `上游 HTTP ${fact.upstream_status ?? "未记录"}` : "未向上游发送"} · {fact.terminal === "completed" ? "传输结束" : fact.terminal === "cancelled" ? "传输取消" : "传输异常"}</p>
      <p className="caption" data-stale-authority={fact.authority_revision !== installation.authority_revision ? "" : undefined}>时长 {formatNumber(fact.duration_ms)} ms · 请求已观测 {formatNumber(fact.request_bytes_observed)} bytes · 响应已观测 {formatNumber(fact.response_bytes_observed)} bytes{fact.authority_revision !== installation.authority_revision ? " · 旧权限版本的记录" : ""}</p>
      {retired && fact.feishu_permissions?.length ? <p>该次传输记录了飞书权限问题。</p> : null}
      {!retired && !fact.feishu_permissions?.length && fact.error ? <p role="status">{fact.error === "lark_user_authorization_required" ? "请连接飞书账号并检查该工具所需的权限。" : fact.error === "upstream_credential_unavailable" ? "上游凭据不可用，请联系管理员，不需要反复登录。" : "传输没有正常结束。先查看当前授权与服务状态，不会自动重试工具操作。"}</p> : null}
      {readyForLogin(installation) && installation.personal_feishu && (!fact.feishu_permissions?.length && fact.error === "lark_user_authorization_required") ?
        <Button asChild variant="outline"><a href={runtimeMemberHref(installation.id)+"#feishu-account"}>查看我的飞书授权</a></Button> : null}
    </> : rejection ? null : <p>尚无传输记录。</p>}
    {retired ? null : <p className="caption">上游凭据{installation.phase !== "ready" ? "正在由管理员处理，当前不可用" : installation.credential_ready ? "已保存，未进行上游健康探测" : "尚未配置，请联系管理员"}。</p>}
    <p className="caption">HTTP 状态和传输结束不是工具任务成功证明；这里不统计服务额度、模型用量或金额。</p>
    </section>
  </>;
}

export function RuntimeMemberPage({model,selectedId,section,memberEmail,selectedConsent}: {readonly selectedConsent?:string|null;readonly memberEmail:string;readonly model: RuntimeMemberModel; readonly selectedId: string | null; readonly section: RuntimeMemberSection}) {
  if (!selectedId) return <RuntimeServiceList model={model} memberEmail={memberEmail} />;
  const selected = model.installations.find(row => row.id === selectedId);
  if (!selected) return <section className="gate" role="alert">
    <h1>没有这个工具服务</h1><p>该服务不存在或你目前无使用权限。</p><a href={runtimeMemberHref()}>查看我的工具</a>
  </section>;
  const ready = readyForLogin(selected);
  const connect = ready && selected.personal_feishu === "required";
  const reconnect = ready ? model.rejections.find(row => row.installation === selected.id && needsReconnect(row)) : undefined;
  return <section className="runtime-detail" id="runtime-detail" aria-labelledby="runtime-detail-title">
    <header className="runtime-member-heading">
      <a className="runtime-back" href={runtimeMemberHref()}><Icon name="back" />返回我的工具</a>
      <h1 id="runtime-detail-title">{selected.label}</h1>
      {selected.access_expires_at && <span className="caption">使用资格于 {formatOperatorInstant(selected.access_expires_at,"second")} 到期</span>}
      {section !== "configuration" && connect && <a href={runtimeMemberHref(selected.id)}>连接飞书账号</a>}
    </header>
    {!ready ? <p className="runtime-recovery" role="status">{selected.state === "retired"
      ? "此服务已永久退役，客户端无法再调用。可查看已记录的授权和最近传输。"
      : "当前服务不可调用，请由管理员处理。重新做 OAuth 登录不能修复上游连接。"}
      {selected.personal_feishu && selected.state !== "retired" && "当前未读取账号状态。"}</p> : null}
    {reconnect ? <RuntimeReconnect installation={selected} rejection={reconnect} section={section} /> : null}
    <nav data-slot="tabs-list" data-variant="line" aria-label="工具服务详情">
      {memberSections.map(([id, label]) => <a key={id} data-slot="tabs-trigger" aria-current={section === id ? "page" : undefined}
        href={runtimeMemberHref(selected.id, id)}>{label}</a>)}
    </nav>
    {section === "configuration" ? <RuntimeMemberConfiguration installation={selected} ready={ready} memberEmail={memberEmail} /> : null}
    {section === "clients" ? <ClientConsents clients={model.consents.filter(client => client.installation === selected.id)} installation={selected} memberEmail={memberEmail} selectedConsent={selectedConsent} /> : null}
    {section === "diagnostics" ? <RuntimeMemberDiagnostics model={model} installation={selected} /> : null}
  </section>;
}

type Installation=RuntimeAdminModel["installations"][number];
function RuntimeAction({installation,action,label,message,details,children,className,variant="outline"}:{readonly installation:Installation;readonly action:string;readonly label?:string;readonly message:string;readonly details?:string;readonly children?:import("react").ReactNode;readonly className?:string;readonly variant?:"outline"|"default"|"destructive"}) {
  const confirmation=`${installation.label}：${message}`;const confirmationDetails=`${installation.resource}。${details??""}`;
  const draft=action==="rename"||action==="path"||action==="tools";
  return <form className={className} autoComplete={draft?"off":undefined} data-dashboard-draft={draft?`runtime-${action}`:undefined}
    data-reconcile-label={action==="tools"?"查看当前配置":undefined} data-draft-scope={draft?String(installation.revision):undefined} method="post" action={`/admin/ui/runtime-installations/${encodeURIComponent(installation.id)}`} data-confirmation={confirmation} data-confirmation-details={confirmationDetails}>
    <input type="hidden" name="action" value={action}/><input type="hidden" name="confirm" value="1"/>
    {action!=="configure"?<><input type="hidden" name="expectedRevision" value={installation.revision}/><input type="hidden" name="operationId" value={action==="recover"?installation.operation_id??"":crypto.randomUUID()}/></>:null}
    {label ? <>{children}<ConfirmationFallback message={confirmation} details={confirmationDetails}/><Button type="submit" variant={variant}>{label}</Button></>
      : <>{action==="tools"?null:<ConfirmationFallback message={confirmation} details={confirmationDetails}/>}{children}</>}
  </form>;
}
function RuntimePathField({installation}:{readonly installation:Installation}) {
  const description=`runtime-path-${installation.id}`;
  return <><Field control={{label:"服务路径",name:"path",value:new URL(installation.resource).pathname,maxLength:65,
    pattern:"/[a-z][a-z0-9\\-]{0,63}",describedBy:description,required:true}}/>
    <p className="caption" id={description}>以 / 和小写字母开头。随后可用小写字母、数字和连字符。</p></>;
}

const feishuDomainTitles: Readonly<Record<string,string>> = {
  docx:"云文档", wiki:"知识库", bitable:"多维表格", calendar:"日历", contact:"通讯录", im:"消息",
  drive:"云空间", sheets:"电子表格", task:"任务", approval:"审批", minutes:"妙记", mail:"邮箱",
};
/** Whose token calls a tool, short enough for a table column. */
const toolIdentity={uat:"成员",tat:"应用",both:"成员，应用备用"} as const;
const hostedToolOrder = new Map(["search-doc","fetch-doc","search-user","add-comments","list-docs","get-user"]
  .map((name,index)=>[name,index]));

function FeishuToolSelection({installation,domains,draft}:{readonly installation:Installation;readonly domains:NonNullable<RuntimeAdminModel["openApiDomains"]>;readonly draft?:readonly string[]}) {
  const enabled=new Set(draft??installation.feishu_tools);
  const domainsByName=new Map(domains);
  const orderedDomains=[...Object.keys(feishuDomainTitles).flatMap(name=>{
    const tools=domainsByName.get(name);
    return tools?[[name,tools] as const]:[];
  }),...domains.filter(([name])=>!Object.hasOwn(feishuDomainTitles,name))];
  const groups:FeishuGroup[]=[{
    name:"hosted",title:"飞书托管工具",
    tools:[...larkHostedTools].sort((a,b)=>(hostedToolOrder.get(a.name)??hostedToolOrder.size)-(hostedToolOrder.get(b.name)??hostedToolOrder.size)).map(tool=>({
      name:tool.name,title:tool.label,description:tool.group?larkToolGroups[tool.group]:undefined,
      scopes:[...tool.scopes],supplementalScopes:tool.supplementalScopes?[...tool.supplementalScopes]:undefined,
      authority:toolIdentity[tool.identity],writes:tool.writes,enabled:enabled.has(tool.name),
    })),
  },...orderedDomains.map(([name,tools])=>({name,title:feishuDomainTitles[name]??name,tools:tools.map(tool=>{
    const executable=larkToolsByName.get(tool.name);
    return {name:tool.name,title:tool.name,description:tool.description,docsUrl:tool.docsUrl,scopes:tool.scopes,alternatives:tool.alternatives,
      writes:executable?.writes,highRisk:executable?.highRisk,
      authority:executable?toolIdentity[executable.identity]
        :tool.scopes.length?"当前执行方式未接入":"核实应用权限后可接入",
      enabled:executable?enabled.has(tool.name):undefined};
  })}))];
  return <section className="feishu-tools-section" aria-label="飞书工具">
    <RuntimeAction installation={installation} action="tools" message="保存飞书工具设置？"
      details="关闭的工具会停止接受新调用。已授权的客户端可使用新增工具，Relay 仍会检查飞书权限。">
      <NativeFeishuToolTree groups={groups}/>
    </RuntimeAction>
  </section>;
}

/** This native POST only previews a draft; the final form carries the reviewed version. */
export function RuntimeToolsReview({installation,domains,selected,operationId}:{installation:Installation;domains:NonNullable<RuntimeAdminModel["openApiDomains"]>;selected:string[];operationId:string}) {
  const changes=feishuToolChanges([...larkToolsByName.values()],new Set(installation.feishu_tools),new Set(selected));
  return <div className="workspace-section">
    <section className="runtime-member-panel" aria-label="确认工具变更">
      <h1>保存「{installation.label}」的工具设置？</h1>
      <p><code>{installation.resource}</code></p>
      <FeishuChangeSummary changes={changes} review/>
      {changes.addedHighRisk.length?<><h2>新增高风险写入</h2><ul>{changes.addedHighRisk.map(name=><li key={name}><code>{name}</code></li>)}</ul></>:null}
      <p>已有客户端刷新后可发现新增工具。关闭的工具将拒绝新的调用。飞书仍会检查权限。</p>
      <form method="post" action={`/admin/ui/runtime-installations/${encodeURIComponent(installation.id)}`}>
        <input type="hidden" name="action" value="tools"/><input type="hidden" name="confirm" value="1"/>
        <input type="hidden" name="expectedRevision" value={installation.revision}/><input type="hidden" name="operationId" value={operationId}/>
        {selected.map(name=><input key={name} type="hidden" name={`tool.${name}`} value="1"/>)}
        <Button type="submit">确认保存工具设置</Button>
      </form>
    </section>
    <details className="runtime-member-panel"><summary>继续调整草稿</summary>
      <FeishuToolSelection installation={installation} domains={domains} draft={selected}/>
    </details>
    <TaskLink href={runtimeAdminHref(installation.id,"tools")}>放弃草稿，查看当前配置</TaskLink>
  </div>;
}

type Tone="ok"|"bad"|"warn"|"no";
/** A tool service's state in one word, for its list row and its page. */
function toolState(row:Installation):{tone:Tone;label:string;attention:boolean} {
  if(row.phase==="writing")return {tone:"warn",label:"写入未确认",attention:true};
  if(row.phase!=="ready")return {tone:"warn",label:"清理未完成",attention:true};
  if(row.state==="unconfigured")return {tone:"warn",label:"尚未配置",attention:true};
  if(row.state==="retired")return {tone:"no",label:"已退役",attention:false};
  if(!row.credential_ready)return {tone:"warn",label:"凭据未就绪",attention:true};
  if(row.state==="disabled")return {tone:"no",label:"已停用",attention:false};
  return {tone:"ok",label:"可用",attention:false};
}
const callable=(row:Installation)=>row.state==="enabled"&&row.phase==="ready"&&row.credential_ready;
const toolPurpose=(row:Installation)=>row.profile==="lark.doc"
  ?`成员飞书身份 · 已启用 ${formatNumber(row.feishu_tools?.length??0)} 个工具`:"共享上游账号";
const accounts=(count:number|null|undefined)=>count===null||count===undefined?"暂时无法读取":`${formatNumber(count)} 个账号`;

/** Every reviewed service in one table; a service opens as its own page. */
function RuntimeList({installations,tools}:{readonly installations:readonly Installation[];readonly tools:ToolListModel|null}) {
  if(!installations.length)return <section className="sheet"><p className="sheet-pad empty">还没有工具服务。工具服务由部署配置提供，每个服务需要明确的访问地址和上游凭据。</p></section>;
  return <section className="sheet tool-list" aria-label="已审查的工具服务">
    <Table aria-label="工具服务"><TableHeader><TableRow><TableHead>服务</TableHead><TableHead>状态</TableHead><TableHead>服务地址</TableHead><TableHead>获准账号</TableHead><TableHead>最近变更</TableHead></TableRow></TableHeader>
      <TableBody>{installations.map(row=>{const changed=tools?.changed?.[row.id];return <TableRow key={row.id} data-runtime-installation={row.id}>
        <TableCell><span className="two-line"><TaskLink href={runtimeAdminHref(row.id)}>{row.label}</TaskLink><span className="caption">{row.state==="unconfigured"?"尚未配置":toolPurpose(row)}</span></span></TableCell>
        <TableCell><StateWord {...toolState(row)}/></TableCell>
        <TableCell><code className="technical">{row.resource}</code></TableCell>
        <TableCell data-tool-delegated={tools?.delegated?(tools.delegated[row.id]??0):"unavailable"}>{row.state==="unconfigured"?"—":accounts(tools?.delegated?(tools.delegated[row.id]??0):null)}</TableCell>
        <TableCell className="caption">{tools?.changed===null?"暂时无法读取":changed?<time dateTime={changed}>{formatOperatorInstant(changed)}</time>:"—"}</TableCell>
      </TableRow>;})}</TableBody></Table>
  </section>;
}

/** The service's state, its one state action, and the four facts an administrator checks first. */
function ToolHead({model,selected,tool,editable}:{readonly model:RuntimeAdminModel;readonly selected:Installation;readonly tool:ToolObjectModel|null|undefined;readonly editable:boolean}) {
  const state=toolState(selected);
  const feishu=selected.profile==="lark.doc";
  const latest=tool?.timeline?.flatMap(day=>day.rows)[0];
  return <section className="sheet object-head tool-head" aria-label="状态与动作">
    <div className="object-state">
      <p className="eyebrow" data-tone={state.attention?"warn":undefined}>{state.attention?<><Icon name="attention"/><span className="sr-only">需要留意：</span></>:null}工具服务 · {selected.profile}</p>
      <h2>{selected.label}</h2>
      <p><StateWord {...state}/><span className="muted"> · {selected.state==="unconfigured"?"尚未配置":installationState[selected.state]}</span></p>
    </div>
    <div className="object-actions">{editable&&selected.state==="enabled"?<RuntimeAction installation={selected} action="disable" label="停用服务" message="停用此服务？后续调用被拒绝，旧客户端授权失效。" details="凭据与成员资格保留。重新启用后客户端需要重新授权。"/>:editable&&selected.credential_ready?<RuntimeAction installation={selected} action="enable" label="启用服务" variant="default" message={feishu?"启用此服务？获准成员可允许客户端访问此服务。":"启用此服务？获准成员可使用团队共享上游账号的工具。"} details="成员通过 OAuth 授权使用。启用不是上游健康或任务成功证明。"/>:null}</div>
    {selected.phase!=="ready"?<section className="runtime-recovery tool-head-note" aria-label="服务恢复" data-runtime-recovery={selected.phase}><p role="alert">{selected.phase==="writing"?"凭据写入结果未确认。不要重新提交凭据。当前无法调用服务。":"权限变更已记录，但旧凭据清理待完成。当前无法调用服务。"}</p><RuntimeAction installation={selected} action="recover" label={selected.phase==="writing"?"放弃未确认凭据并停用":"重试清理"} message={selected.phase==="writing"?"放弃这次凭据写入？服务将停用，旧客户端授权失效。":"继续当前版本的凭据清理？"} details={selected.phase==="writing"?"全部凭据会被清除；不会重复写入候选凭据。":"不重新写入凭据，不恢复旧授权。"}/></section>
      :selected.state==="unconfigured"?<section className="runtime-recovery tool-head-note" aria-label="建立服务配置"><p>建立配置后，再绑定上游凭据并授予成员资格。</p><RuntimeAction installation={selected} action="configure" label="建立配置" message="建立此已审查服务的配置？" details="初始状态为停用，尚无上游凭据和成员资格。"><RuntimePathField installation={selected}/></RuntimeAction></section>
      :selected.state==="retired"?<p className="tool-head-note" role="status" data-runtime-blocker="retired">服务已退役。此服务的路径仍保留，无法再次启用。</p>
      :!selected.credential_ready?<p className="runtime-recovery tool-head-note" role="status">先绑定上游凭据，再启用服务。{model.section!=="settings"?<> <TaskLink href={runtimeAdminHref(selected.id)}>打开服务配置</TaskLink></>:null}</p>:null}
    <dl className="tool-facts">
      <div><dt>{selected.state==="unconfigured"?"建议地址":"服务地址"}</dt><dd data-runtime-snippet=""><code className="technical">{selected.resource}</code><Button type="button" variant="ghost" size="icon" data-runtime-copy="" aria-label="复制服务地址" hidden><Icon name="copy"/></Button><span role="status" className="caption"/></dd></div>
      <div><dt>上游凭据</dt><dd>{selected.phase==="writing"?"写入结果未确认":selected.phase!=="ready"?"旧凭据清理未完成":selected.credential_ready?"已保存 · 未探测":"未保存"}</dd></div>
      <div><dt>获准账号</dt><dd data-tool-delegated={tool?.delegated??"unavailable"}>{selected.state==="unconfigured"?"还没有成员资格":<TaskLink href={runtimeAdminHref(selected.id,"members")}>{accounts(tool?.delegated)}</TaskLink>}{selected.state!=="unconfigured"&&!callable(selected)?<span className="caption">恢复可用前无法调用</span>:null}</dd></div>
      <div><dt>最近变更</dt><dd>{tool?.timeline===null?"暂时无法读取":latest?<><time dateTime={latest.at}>{latest.when}</time> {latest.title}</>:"还没有记录"} · <TaskLink href={runtimeAdminHref(selected.id,"timeline")}>时间线</TaskLink></dd></div>
    </dl>
  </section>;
}

function ToolMembers({model,selected,delegated}:{readonly model:RuntimeAdminModel;readonly selected:Installation;readonly delegated:number|null|undefined}) {
  const feishu=selected.profile==="lark.doc";
  return <section className="tool-members" aria-label="成员使用资格">
    <div className="tool-members-bar">
      <form method="get" action="/admin" role="search" aria-label="搜索可授权成员" data-dashboard-search="true" className="runtime-member-search"><input type="hidden" name="view" value="runtime"/><input type="hidden" name="section" value="members"/><input type="hidden" name="installation" value={selected.id}/><Field control={{label:"组织邮箱或成员 ID",name:"q",value:model.search,maxLength:256}}/><Button type="submit" variant="outline">搜索成员</Button></form>
      <p className="caption">{delegated===null||delegated===undefined?"获准账号数暂时无法读取":`${formatNumber(delegated)} 个账号获准`}</p>
    </div>
    {model.members === null ? <p role="alert" data-read-state="unavailable">成员资格暂时无法读取。 <a href={runtimeAdminHref(selected.id,"members",model.search,model.page)}>重新读取</a></p> : <div className="sheet">
    <Table className="runtime-member-table" aria-label="成员服务资格"><TableHeader><TableRow><TableHead>成员</TableHead><TableHead>服务使用资格</TableHead><TableHead>到期（UTC）</TableHead><TableHead><span className="sr-only">操作</span></TableHead></TableRow></TableHeader><TableBody>{model.members.map(member=>{
      const expired = member.state === "expired";
      const revoke = member.state === "granted" || (expired && !member.canGrant);
      const subject = member.email ?? member.id;
      const accessLabel = expired ? "已过期" : member.state === "granted" ? "已授予" : "未授予";
      const confirmation = revoke
        ? `撤回 ${subject} 的「${selected.label}」使用资格？${expired ? "此授权已过期。" : "后续调用被拒绝。"}`
        : `授予 ${subject} 不设期限的「${selected.label}」使用资格？${feishu ? "可允许客户端访问此服务。" : "可使用团队共享上游账号的工具。"}`;
      const confirmationDetails = `${selected.resource}。${revoke ? "保留记录，不影响其他成员和浏览器登录。" : feishu ? "成员允许客户端访问整个服务。管理员以后新增的工具对已有客户端生效，调用时仍要检查飞书权限。" : "通过 OAuth 使用，不保证资源隔离。"}`;
      return <TableRow key={member.id}>
        <TableCell>{subject}{member.status !== "active" ? <span className="record-subline">成员已停用</span> : null}</TableCell>
        <TableCell><Badge data-access-state={member.state ?? "absent"}>{accessLabel}</Badge></TableCell>
        <TableCell>{member.state === "granted" || expired
          ? (member.expires_at ? <time dateTime={member.expires_at}>{formatOperatorInstant(member.expires_at,"second")}</time> : "不设期限") : "—"}</TableCell>
        <TableCell>{selected.state !== "retired" && selected.phase === "ready" && (revoke || member.canGrant) ?
          <form method="post" action={`/admin/ui/runtime-installations/${encodeURIComponent(selected.id)}`}
            data-confirmation={confirmation} data-confirmation-details={confirmationDetails}>
            <input type="hidden" name="action" value="access"/><input type="hidden" name="returnSearch" value={model.search}/>
            <input type="hidden" name="returnPage" value={model.page}/><input type="hidden" name="confirm" value="1"/>
            <input type="hidden" name="subject" value={member.id}/><input type="hidden" name="expectedRevision" value={member.revision}/>
            <input type="hidden" name="state" value={revoke ? "revoked" : "granted"}/><input type="hidden" name="expiresAt" value=""/>
            <ConfirmationFallback message={confirmation} details={confirmationDetails}/>
            <Button type="submit" variant={revoke ? "outline" : "default"}>{revoke ? "撤回资格" : "授予资格"}</Button>
          </form> : <span className="caption">当前不可修改</span>}</TableCell>
      </TableRow>;
    })}</TableBody></Table>
    {!model.members.length?<p className="sheet-pad empty">{model.search?"没有匹配的成员。":"还没有可授权的成员。"}</p>:null}
    {model.page>1||model.more?<nav className="sheet-foot runtime-member-pagination" aria-label="成员分页">{model.page>1?<TaskLink href={runtimeAdminHref(selected.id,"members",model.search,model.page-1)}>上一页</TaskLink>:<span/>}{model.more?<TaskLink href={runtimeAdminHref(selected.id,"members",model.search,model.page+1)}>下一页</TaskLink>:null}</nav>:null}
    </div>}
    <p className="caption">浏览器授予的服务使用资格不设期限。获准成员在自己的工具页决定允许哪些客户端访问此服务；撤回后，这些客户端授权立即失效。{feishu?"":"获准成员使用共享上游账号，资源不按成员隔离。"}</p>
  </section>;
}

/** One group of settings: what it changes on the left, its form on the right. */
function ToolSetting({title,description,children}:{readonly title:string;readonly description:string;readonly children:import("react").ReactNode}) {
  return <section className="sheet tool-setting" aria-label={title}>
    <header><h2>{title}</h2><p className="caption">{description}</p></header>
    <div className="tool-setting-body">{children}</div>
  </section>;
}

function ToolSettings({selected}:{readonly selected:Installation}) {
  const feishu=selected.profile==="lark.doc";
  return <div className="tool-settings">
    <ToolSetting title="名称与地址" description="名称只在控制台和授权页显示。更改路径后旧地址关闭，已有客户端授权失效。">
      <RuntimeAction className="tool-setting-row" installation={selected} action="rename" label="保存名称" message="更改显示名称？" details="服务地址和上游权限不变。"><Field control={{label:"服务名称",name:"label",value:selected.label,maxLength:64,required:true}}/></RuntimeAction>
      <RuntimeAction className="tool-setting-row" installation={selected} action="path" label="保存路径" message="更改服务路径？旧地址将关闭，已有客户端授权失效。" details="获准成员需要在客户端更新地址并重新授权。旧路径继续保留。"><div className="tool-setting-field"><RuntimePathField installation={selected}/></div></RuntimeAction>
    </ToolSetting>
    {feishu?<ToolSetting title="飞书应用凭据" description="凭据只写不读。保存会重新绑定服务，已有客户端需要重新授权；成员和应用令牌自动续期不影响授权。">
      <RuntimeAction installation={selected} action="supply" label="保存飞书应用" variant="default" message="保存飞书应用凭据？已有客户端授权将失效。" details="成员保留工具服务使用资格，客户端需要重新授权。">
        <input type="hidden" name="authority" value="rebind"/>
        <Field control={{label:"凭据请求头名",name:"credentialHeader",value:selected.credential_header,required:true,maxLength:64}}/>
        <div className="tool-setting-pair">
          <Field control={{label:"App ID",name:"appId",required:true,autoComplete:"off",maxLength:128}}/>
          <Field control={{label:"App Secret",name:"appSecret",type:"password",required:true,autoComplete:"off",maxLength:256}}/>
        </div>
      </RuntimeAction>
    </ToolSetting>:<ToolSetting title="上游凭据" description="凭据只写不读。同一账号下更新凭据会保留客户端授权；更换请求头或账号会让已有客户端授权失效。">
      <div className="runtime-credential-editor">
        {selected.credential_ready?<fieldset className="runtime-credential-modes"><legend className="sr-only">凭据操作</legend><label><input type="radio" name={`credential-mode-${selected.id}`} value="same" defaultChecked/>同一上游账号</label><label><input type="radio" name={`credential-mode-${selected.id}`} value="rebind"/>更改请求头或账号</label></fieldset>:null}
        {selected.credential_ready?<div data-credential-mode="same"><RuntimeAction installation={selected} action="supply" label="更新凭据" variant="default" message="确认新凭据仍属于同一上游账号及同一权限？" details="保存后清理旧凭据，已有客户端授权保留。不要将不同上游账号当成材料轮换。"><input type="hidden" name="authority" value="same"/><Field control={{label:"新的凭据",name:"material",type:"password",required:true,autoComplete:"off",maxLength:4096}}/></RuntimeAction></div>:null}
        <div data-credential-mode="rebind"><RuntimeAction installation={selected} action="supply" label="绑定上游凭据" variant="default" message="保存请求头和凭据？旧客户端授权将失效。" details="旧上游资源和历史不会迁移。启用后获准成员使用新上游账号的共享工具权限。"><input type="hidden" name="authority" value="rebind"/><Field control={{label:"凭据请求头名",name:"credentialHeader",value:selected.credential_header,required:true,maxLength:64}}/><Field control={{label:"上游凭据",name:"material",type:"password",required:true,autoComplete:"off",maxLength:4096}}/></RuntimeAction></div>
      </div>
    </ToolSetting>}
    <section className="tool-retirement" aria-label="退役服务">
      <div><h2>永久退役服务</h2><p className="caption">退役后不能重新启用，已有客户端授权立即失效。路径保留，不会再分配。</p></div>
      <RuntimeAction installation={selected} action="retire" label="永久退役服务" variant="destructive" message="永久退役此服务？不能重新启用，客户端授权立即失效。" details="后续调用被拒绝并清理上游凭据；不撤回已执行的上游操作。"/>
    </section>
    <p className="caption">{selected.profile} · 配置版本 {selected.revision} · 权限版本 {selected.authority_revision}</p>
  </div>;
}

export function RuntimeAdminPage({model,tool,tools}:{readonly model:RuntimeAdminModel;readonly tool?:ToolObjectModel|null;readonly tools?:ToolListModel|null}) {
  const selected=model.installations.find(row=>row.id===model.selectedId);
  if(!model.selectedId)return <div className="runtime-admin-workspace">
    <p className="page-intro">由管理员保存凭据、再委托给账号使用的外部工具。工具服务由部署配置提供。</p>
    <RuntimeList installations={model.installations} tools={tools??null}/>
  </div>;
  const root={label:"工具服务",href:runtimeAdminHref()};
  if(!selected)return <div className="runtime-admin-workspace">
    <ObjectCrumb root={root} trail={[{label:"没有这个工具服务"}]}/>
    <section className="sheet" data-runtime-missing=""><div className="sheet-pad"><h2>没有这个工具服务</h2><p className="caption">这个工具服务当前不可用。</p><TaskLink className="text-link" href={runtimeAdminHref()}>查看工具服务<Icon name="arrow"/></TaskLink></div></section>
  </div>;
  const editable=selected.phase==="ready"&&selected.state!=="unconfigured"&&selected.state!=="retired";
  const feishu=selected.profile==="lark.doc";
  const sections:{id:RuntimeSection;label:string;count?:number|null}[]=[{id:"settings",label:"服务配置"}];
  if(selected.state!=="unconfigured")sections.push({id:"members",label:"成员资格",count:tool?.delegated});
  if(editable&&feishu)sections.push({id:"tools",label:"飞书工具",count:selected.feishu_tools?.length});
  sections.push({id:"timeline",label:"时间线"});
  return <section className="runtime-admin-workspace tool-object" id="runtime-detail" tabIndex={-1} aria-label={`${selected.label} 管理`}>
    <ObjectCrumb root={root} trail={[{label:selected.label}]}/>
    <ToolHead model={model} selected={selected} tool={tool} editable={editable}/>
    <nav className="tool-tabs" data-slot="tabs-list" data-variant="line" aria-label="服务管理">
      {sections.map(section=><TaskLink key={section.id} data-slot="tabs-trigger"
        aria-current={model.section===section.id?"page":undefined}
        href={runtimeAdminHref(selected.id,section.id,section.id==="members"?model.search:"",section.id==="members"?model.page:1)}>
        {section.label}{section.count!==undefined&&section.count!==null?<span className="tool-tab-count" aria-hidden="true">{formatNumber(section.count)}</span>:null}</TaskLink>)}
    </nav>
    {model.section==="members"?<ToolMembers model={model} selected={selected} delegated={tool?.delegated}/>:null}
    {model.section==="settings"?editable?<ToolSettings selected={selected}/>
      :<p className="caption">{selected.state==="retired"?"服务已退役，配置不能再修改。":selected.state==="unconfigured"?"建立配置后，再绑定上游凭据。":"凭据处理完成后，才能修改配置。"}</p>:null}
    {model.section==="tools"&&model.openApiDomains?<FeishuToolSelection installation={selected} domains={model.openApiDomains}/>:null}
    {model.section==="timeline"?<section className="sheet" aria-labelledby="tool-timeline">
      <div className="sheet-head"><h2 id="tool-timeline">最近变更</h2><a className="text-link" href={adminHref("timeline",{subject:`tool:${selected.id}`,window:"all"})} data-dashboard-link="">完整时间线<Icon name="arrow"/></a></div>
      {tool?.timeline ? <TimelineList days={tool.timeline} empty="还没有记录到这个服务的变更。"/> : <p className="sheet-pad" role="alert">时间线暂时无法读取。</p>}
    </section>:null}
  </section>;
}

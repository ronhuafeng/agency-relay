import { Fragment } from "react";
import type { MemberLocation, MemberTimelineKind, MemberTimelineWindow } from "../../member-location";
import { MEMBER_TIMELINE_KINDS, MEMBER_TIMELINE_WINDOWS } from "../../member-location";
import type { MemberDenialDetail, MemberTimelineModel } from "../../member-data";
import { allowanceStop, allowanceUsed } from "../../member-data";
import { serviceLabel } from "../../client-setup";
import type { MemberRequestPage, MemberRequestDetail } from "../../member-requests";
import { useMemberScope } from "../../member-scope";
import { formatNumber, formatOperatorInstant, formatRecentInstant } from "../../format";
import type { ReadFact } from "../../member-access";
import type { SurfaceCreditState } from "../../../auth/credits";
import { Button } from "../components/button";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { Input } from "../components/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Icon } from "../icon";
import { StateWord } from "../state-word";
import { TimelineList } from "../timeline-list";
import { UsagePage, type UsagePageModel } from "./usage";
import { MemberPageHead } from "./member-home";

const INTRO = "你的请求、被拒的原因，以及影响到你的变更。";
const SERVICE_INTRO = "这个服务账号的请求、被拒的原因，以及影响到它的变更。";
const KIND_LABEL: Record<MemberTimelineKind, string> = { requests: "请求", denials: "被拒", change: "变更" };
const WINDOW_LABEL: Record<MemberTimelineWindow, string> = { "1d": "1 天", "7d": "7 天", "30d": "30 天" };
const WIDER: Partial<Record<MemberTimelineWindow, MemberTimelineWindow>> = { "1d": "7d", "7d": "30d" };

/** A key filter that works without script: a native select and a submit. */
function KeyFilter({ keys, selected, view, hidden }: { readonly keys: readonly { id: string; label: string }[]; readonly selected: string | null; readonly view: "timeline" | "requests"; readonly hidden: Readonly<Record<string, string | null>> }) {
  const scope = useMemberScope();
  return <form className="member-key-filter" method="get" action={scope.service ? scope.prefix : "/admin"} aria-label="按密钥筛选">
    {scope.service ? null : <input type="hidden" name="area" value="me" />}
    <input type="hidden" name="view" value={view} />
    {Object.entries(hidden).map(([name, value]) => value === null ? null : <input key={name} type="hidden" name={name} value={value} />)}
    <label htmlFor={`member-${view}-key`}>密钥</label>
    <div className="member-key-filter-row">
      <NativeSelect id={`member-${view}-key`} name="key" defaultValue={selected ?? ""}>
        <NativeSelectOption value="">全部密钥</NativeSelectOption>
        {keys.map(key => <NativeSelectOption key={key.id} value={key.id}>{key.label}</NativeSelectOption>)}
      </NativeSelect>
      <Button type="submit" variant="outline">筛选</Button>
    </div>
  </form>;
}

const DENIAL_HELP: Readonly<Record<string, string>> = {
  surface_credit_exhausted: "本月这个服务的额度已用完。之后的请求在到达上游前被 Relay 拒绝，不计额度。",
  surface_disabled: "这个服务没有对你开放。请求在到达上游前被 Relay 拒绝。",
  scope_denied: "这把密钥不含这个服务。换用含这个服务的密钥，或创建一把新密钥。",
  api_key_expired: "这把密钥已过期。更换密钥后，在使用它的地方换上新密钥。",
  invalid_api_key: "这把密钥已撤销，不会恢复。创建一把新密钥。",
  user_inactive: "账号已停用。只有管理员能重新启用。",
  reauth_required: "密钥使用的团队连接需要管理员重新连接。这不是你的密钥或客户端的问题。",
  credential_inactive: "密钥使用的连接现在不可用，需要管理员处理。",
  credential_paused: "密钥使用的连接已暂停接收请求，需要管理员恢复。",
  personal_connection_unavailable: "你的个人订阅现在不可用，重新授权后恢复。",
  personal_codex_unavailable: "你的个人订阅现在不可用，重新授权后恢复。",
  personal_connection_required: "这个操作只能经你自己的个人订阅调用。"
};

function DenialAside({ denial, now }: { readonly denial: MemberDenialDetail; readonly now: Date }) {
  const scope = useMemberScope();
  const credit = denial.code === "surface_credit_exhausted";
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const action = denial.code === "api_key_expired" || denial.code === "invalid_api_key" || denial.code === "scope_denied" ? { label: "密钥与客户端", href: scope.href("keys") }
    : !scope.service && denial.code.startsWith("personal_") ? { label: "重新授权个人订阅", href: scope.href("credentials") } : null;
  return <aside className="sheet span-4 timeline-selection" aria-labelledby="member-denial" data-denial-reason={denial.code}>
    <div className="sheet-head"><h2 id="member-denial">为什么被拒</h2></div>
    <div className="sheet-pad">
      <p><strong>{denial.surface ? `${denial.surface}：` : ""}{denial.reason}。</strong></p>
      <p className="caption">{DENIAL_HELP[denial.code] ?? "请求在到达上游前被 Relay 拒绝。需要帮助时，把时间和原因告诉管理员。"}</p>
      <dl className="fact-list">
        <dt>客户端看到</dt><dd className="technical">{denial.code}</dd>
        <dt>次数</dt><dd>至少 {formatNumber(denial.count)} 次</dd>
        <dt>最早</dt><dd>{formatRecentInstant(denial.from, now)}</dd>
        <dt>最近</dt><dd>{formatRecentInstant(denial.to, now)}</dd>
        <dt>密钥</dt><dd>{denial.keys.map(key => `${key.label} ${formatNumber(key.count)} 次`).join("，")}</dd>
        {credit ? <><dt>额度重置</dt><dd>{resets} 00:00 UTC</dd></> : null}
      </dl>
    </div>
    <div className="sheet-head"><h3>你可以</h3></div>
    <div className="sheet-pad">
      {action ? <Button asChild><a href={action.href}>{action.label}</a></Button> : null}
      <p className="caption">{credit ? "额度对这个服务的所有连接都计，个人订阅也一样。请管理员提高额度；提高后立即生效。"
        : action ? "处理后，新的请求不再因为这个原因被拒。" : "由管理员处理后自动恢复，不需要更换密钥。"}</p>
    </div>
  </aside>;
}

export function MemberTimelinePage({ model, location, now }: { readonly model: MemberTimelineModel; readonly location: MemberLocation; readonly now: Date }) {
  const scope = useMemberScope();
  const { timeline, denial } = model;
  const href = (changes: { kind?: MemberTimelineKind | null; window?: MemberTimelineWindow; entry?: string | null }) => scope.location("timeline", {
    key: location.key, kind: changes.kind === undefined ? location.kind : changes.kind,
    window: (changes.window ?? location.window) === "7d" ? null : changes.window ?? location.window, entry: changes.entry ?? null
  });
  const counts: Record<MemberTimelineKind, string> = {
    requests: formatNumber(timeline.totals.requests), change: formatNumber(timeline.totals.change),
    denials: timeline.totals.denials ? `至少 ${formatNumber(timeline.totals.denials)}` : "0"
  };
  const selection = timeline.selection;
  const selected = denial ? model.denialEntry : selection?.id ?? null;
  const wider = WIDER[location.window];
  return <>
    <MemberPageHead section="records" view="timeline" intro={scope.service ? SERVICE_INTRO : INTRO} />
    <div className="page-grid">
      <div className="timeline-filters span-12">
        <KeyFilter keys={model.keys} selected={location.key} view="timeline" hidden={{ kind: location.kind, window: location.window === "7d" ? null : location.window }} />
        <nav className="chip-group" aria-label="类型">
          <a href={href({ kind: null })} aria-current={location.kind === null ? "true" : undefined}>全部</a>
          {MEMBER_TIMELINE_KINDS.map(kind => <a key={kind} href={href({ kind })} aria-current={location.kind === kind ? "true" : undefined}>{KIND_LABEL[kind]} <b>{counts[kind]}</b></a>)}
        </nav>
        <nav className="segmented" aria-label="时段">{MEMBER_TIMELINE_WINDOWS.map(window => <a key={window} href={href({ window })} aria-current={location.window === window ? "true" : undefined}>{WINDOW_LABEL[window]}</a>)}</nav>
      </div>
      <section className={`sheet ${denial || selection ? "span-8" : "span-12"}`} aria-label="记录">
        <TimelineList days={timeline.days} selectedId={selected} entryHref={id => href({ entry: id })} empty={`${WINDOW_LABEL[location.window]}内没有记录。`} />
        <div className="sheet-foot">
          <span className="caption">{timeline.retentionDays ? `请求与被拒保留 ${timeline.retentionDays} 天。` : ""}被拒次数按时段合并，显示为“至少”。</span>
          {wider ? <a className="text-link" href={href({ window: wider })}>更早的记录<Icon name="arrow" /></a> : null}
        </div>
      </section>
      {denial ? <DenialAside denial={denial} now={now} />
        : selection ? <aside className="sheet span-4 timeline-selection" aria-labelledby="member-entry">
          <div className="sheet-head"><h2 id="member-entry">{selection.title}</h2><a className="text-link" href={href({ entry: null })}>关闭</a></div>
          <div className="sheet-pad"><dl className="fact-list">{selection.facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd className={label === "记录 ID" ? "technical" : undefined}>{value}</dd></Fragment>)}</dl></div>
        </aside> : null}
    </div>
  </>;
}

const RESULT_LABEL = { ok: "成功", error: "失败" } as const;

function RequestState({ status }: { readonly status: "ok" | "error" | "unknown" }) {
  return status === "ok" ? <StateWord tone="ok" label="成功" /> : status === "error" ? <StateWord tone="bad" label="失败" /> : <StateWord tone="no" label="结果未知" />;
}

function chargeText(charge: MemberRequestDetail["charge"]): string {
  if (charge === "unavailable") return "暂时无法读取";
  if (!charge) return "不计次：这次请求没有扣减额度";
  return `计次：扣减 ${formatNumber(charge.credits)} 次额度${charge.confirmed ? "" : "（尚未确认上游结果）"}`;
}

export function MemberRequestsPage({ model, location, now }: { readonly model: MemberRequestPage & { readonly retentionDays: number | null }; readonly location: MemberLocation; readonly now: Date }) {
  const scope = useMemberScope();
  const href = (changes: Partial<Pick<MemberLocation, "result" | "day" | "record" | "before" | "request">>) => scope.location("requests", {
    key: location.key, result: changes.result === undefined ? location.result : changes.result,
    day: changes.day === undefined ? location.day : changes.day, request: changes.request === undefined ? location.request : changes.request,
    before: changes.before === undefined ? location.before : changes.before, record: changes.record ?? null, op: location.op
  });
  const detail = model.detail;
  const filtered = location.key || location.result || location.day || location.request || location.op;
  return <>
    <MemberPageHead section="records" view="requests" intro={scope.service ? SERVICE_INTRO : INTRO} />
    <div className="page-grid">
      <div className="timeline-filters span-12">
        <KeyFilter keys={model.keys} selected={location.key} view="requests" hidden={{ result: location.result, day: location.day, request: location.request, op: location.op }} />
        <nav className="chip-group" aria-label="结果">
          <a href={href({ result: null, before: null })} aria-current={location.result === null ? "true" : undefined}>全部</a>
          {(["ok", "error"] as const).map(result => <a key={result} href={href({ result, before: null })} aria-current={location.result === result ? "true" : undefined}>{RESULT_LABEL[result]}</a>)}
        </nav>
        <form className="member-request-search" method="get" action={scope.service ? scope.prefix : "/admin"} role="search" aria-label="按请求编号查找">
          {scope.service ? null : <input type="hidden" name="area" value="me" />}
          <input type="hidden" name="view" value="requests" />
          {location.key ? <input type="hidden" name="key" value={location.key} /> : null}
          <label htmlFor="member-request-id">请求编号</label>
          <div className="member-key-filter-row"><Input id="member-request-id" name="request" type="search" defaultValue={location.request ?? ""} placeholder="客户端的请求编号或记录 ID" maxLength={128} autoComplete="off" /><Button type="submit" variant="outline">查找</Button></div>
        </form>
      </div>
      {location.day || location.request || model.operation ? <p className="span-12 member-filter-note" data-request-filter={location.op ?? undefined}>
        {model.operation ? <>只看「{model.operation}」的请求。</> : null}{location.day ? <>只看 {location.day} UTC 的请求。</> : null}{location.request ? <>只看请求编号 <code>{location.request}</code>。</> : null}
        <a className="text-link" href={scope.location("requests", { key: location.key, result: location.result })}>清除</a></p> : null}
      <section className={`sheet ${detail ? "span-8" : "span-12"}`} aria-labelledby="member-requests">
        <div className="sheet-head"><h2 id="member-requests">{scope.service ? "请求" : "我的请求"}</h2><span className="caption">{model.retentionDays ? `最近 ${model.retentionDays} 天 · ` : ""}每页 25 条</span></div>
        {model.rows.length ? <Table className="member-request-table" aria-labelledby="member-requests">
          <TableHeader><TableRow><TableHead>时间</TableHead><TableHead>操作</TableHead><TableHead>密钥</TableHead><TableHead>结果</TableHead><TableHead className="numeric">耗时</TableHead></TableRow></TableHeader>
          <TableBody>{model.rows.map(row => <TableRow key={row.id} data-request-record={row.id} aria-selected={detail?.id === row.id ? "true" : undefined}>
            <TableCell><a href={href({ record: row.id })}><time dateTime={row.at}>{formatRecentInstant(row.at, now)}</time></a></TableCell>
            <TableCell><span className="two-line"><span>{row.operation}</span><span className="caption">{row.service}{row.path ? ` · ${row.method} ${row.path}` : ""}</span></span></TableCell>
            <TableCell>{row.keyLabel ?? "—"}</TableCell>
            <TableCell><RequestState status={row.status} />{row.status !== "ok" ? <span className="caption member-request-reason">{row.reason}</span> : null}</TableCell>
            <TableCell className="numeric">{row.latencyMs === null ? "—" : `${formatNumber(row.latencyMs)} ms`}</TableCell>
          </TableRow>)}</TableBody>
        </Table> : <p className="sheet-pad">{filtered || location.before ? "没有符合条件的请求。" : `${model.retentionDays ? `最近 ${model.retentionDays} 天` : ""}没有放行的请求。被拒的请求不在这里，见时间线。`}</p>}
        <div className="sheet-foot">
          <span className="caption">这里只有放行到上游的请求；被拒的请求按原因记在时间线上。</span>
          {model.next ? <a className="text-link" href={href({ before: model.next })}>更早的请求<Icon name="arrow" /></a>
            : location.before ? <a className="text-link" href={href({ before: null })}>回到最新</a> : null}
        </div>
      </section>
      {detail ? <aside className="sheet span-4 timeline-selection" aria-labelledby="member-request-detail" data-request-detail={detail.id}>
        <div className="sheet-head"><h2 id="member-request-detail">{detail.operation}</h2><a className="text-link" href={href({})}>关闭</a></div>
        <div className="sheet-pad"><dl className="fact-list">
          <dt>时间</dt><dd>{formatOperatorInstant(detail.at)}</dd>
          <dt>结果</dt><dd><RequestState status={detail.status} />{detail.status !== "ok" ? <span className="caption"> · {detail.reason}</span> : null}</dd>
          <dt>是否计次</dt><dd data-request-charge={detail.charge === "unavailable" ? "unknown" : detail.charge ? "counted" : "not-counted"}>{chargeText(detail.charge)}</dd>
          <dt>服务</dt><dd>{detail.service}{detail.via ? ` · 经${detail.via === "personal" ? "个人订阅" : "团队连接"}` : ""}</dd>
          {detail.path ? <><dt>路径</dt><dd className="technical">{detail.method} {detail.path}</dd></> : null}
          <dt>密钥</dt><dd>{detail.keyLabel ?? "—"}</dd>
          {detail.upstreamStatus !== null ? <><dt>上游状态</dt><dd>HTTP {detail.upstreamStatus}</dd></> : null}
          <dt>耗时</dt><dd>{detail.latencyMs === null ? "未记录" : `${formatNumber(detail.latencyMs)} ms`}</dd>
          <dt>令牌</dt><dd>{detail.tokens === null ? "未记录" : `${formatNumber(detail.tokens)}${detail.inputTokens !== null && detail.outputTokens !== null ? `（输入 ${formatNumber(detail.inputTokens)}，输出 ${formatNumber(detail.outputTokens)}）` : ""}`}</dd>
          {detail.requestId ? <><dt>请求编号</dt><dd className="technical">{detail.requestId}</dd></> : null}
          <dt>记录 ID</dt><dd className="technical">{detail.id}</dd>
        </dl></div>
        <div className="sheet-foot"><span className="caption">不保存请求和响应的内容。</span></div>
      </aside> : null}
    </div>
  </>;
}

function remaining(state: SurfaceCreditState): string {
  if (state.mode === "unlimited") return "不限";
  if (state.mode === "disabled") return "已停用";
  return state.remaining_credits === null ? "无法读取" : formatNumber(state.remaining_credits);
}

/** This month's allowance per service: the one place a member reads their quota. */
export function MemberQuota({ states }: { readonly states: ReadFact<SurfaceCreditState[]> }) {
  const scope = useMemberScope();
  return <section className="sheet" aria-labelledby="member-quota" data-member-quota="true">
    <div className="sheet-head"><h2 id="member-quota">本月额度</h2>{states.known && states.value[0] ? <span className="caption">UTC · {states.value[0].reset_at.slice(0, 10)} 重置</span> : null}</div>
    {!states.known ? <p className="sheet-pad" role="alert" data-read-state="unknown">额度暂时无法读取。<a href={scope.href("usage")}>重新读取</a></p>
      : <ul className="member-services member-quota">
        <li className="member-services-head" aria-hidden="true"><span>服务</span><span>剩余</span><span>已用 / 上限</span><span>来源</span></li>
        {states.value.map(state => {
          const surface = state.surface_grant.split(":")[1]!;
          const cap = state.mode === "limited" ? state.monthly_allowance : null;
          const stop = allowanceStop(state);
          const share = cap !== null && cap > 0 ? Math.min(100, state.consumed_credits / cap * 100) : null;
          return <li key={surface} data-surface={surface} data-credit-mode={state.mode}>
            <span className="two-line"><strong>{serviceLabel(surface)}</strong>{stop ? <span className="caption" data-credit-detail={stop}>{stop === "zero-allowance" ? "额度为 0，只能使用不计额度的操作" : "本月额度已用完"}</span> : null}</span>
            <span className="two-line"><strong data-credit-remaining="">{remaining(state)}</strong><span className="caption">credits</span></span>
            <span className="two-line"><span className="member-credit-value"><span className="sr-only">已用 / 上限：</span>{allowanceUsed(state)}</span>
              {share !== null ? <span className="member-meter" role="img" aria-label={`${serviceLabel(surface)} 本月已用 ${Math.round(share)}%`} data-full={share >= 100 ? "true" : undefined}><i style={{ width: `${share}%` }} /></span> : null}</span>
            <span className="caption">{state.source === "personal" ? scope.service ? "服务账号单独设置" : "个人额度" : "组织默认"}</span>
          </li>;
        })}
      </ul>}
    <div className="sheet-foot"><span className="caption">此账号的密钥共用各服务的额度；更换密钥后本月已用额度保留。被拒的请求不计额度。</span></div>
  </section>;
}

export function MemberUsagePage({ model, credits }: { readonly model: UsagePageModel; readonly credits: ReadFact<SurfaceCreditState[]> }) {
  const scope = useMemberScope();
  return <>
    <MemberPageHead section="records" view="usage" intro={scope.service ? SERVICE_INTRO : INTRO} />
    <MemberQuota states={credits} />
    <UsagePage model={model} />
  </>;
}

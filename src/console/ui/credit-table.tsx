import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { CreditPolicyControl } from "./models";
import { CreditPolicyForm, ExpectedPolicy } from "./forms";
import { useEnhanced } from "./use-enhanced";
import { Button } from "./components/button";
import { Progress } from "./components/progress";
import { ConfirmationFallback, confirmationAttributes, type Confirmation } from "./fields";
import { StateWord } from "./state-word";
import { formatNumber } from "../format";

interface CreditTableState {
  readonly mode: "limited" | "unlimited" | "disabled";
  readonly source: "personal" | "organization";
  readonly monthly_allowance: number | null;
  readonly consumed_credits: number;
  readonly remaining_credits: number | null;
  readonly reset_at: string;
}
export interface CreditTableRow {
  readonly control: CreditPolicyControl;
  readonly state: CreditTableState | null;
  readonly keyAccess: "granted" | "paused" | "expired" | "none";
  /** The connections this account's keys use for the service; a personal one has no page here. */
  readonly connections: ReadonlyArray<{ readonly label: string; readonly href: string | null }>;
  /** Today through this service, with what refuses its requests; null when unread. */
  readonly today: { readonly requests: number; readonly failed: number; readonly href: string; readonly exceptions: ReadonlyArray<{ readonly tone: "bad" | "warn" | "no"; readonly label: string }> } | null;
}

/** This month's use against the allowance. A limit of nothing used is the limit alone. */
function Used({ state, label }: { readonly state: CreditTableState; readonly label: string }) {
  const used = formatNumber(state.consumed_credits);
  if (state.mode !== "limited") return <p className={state.mode === "disabled" ? "quiet" : undefined}>{state.mode === "unlimited" ? `${used} 不限额` : state.consumed_credits ? `${used} 已停用` : "已停用"}</p>;
  const allowance = state.monthly_allowance ?? 0;
  if (allowance === 0) return <p className="quiet">{state.consumed_credits ? `${used} / 0` : "额度为 0"}</p>;
  const share = Math.min(100, Math.max(0, state.consumed_credits / allowance * 100));
  return <><p>{used} / {formatNumber(allowance)}</p><Progress aria-label={`${label} 本月已用额度占比`} value={share} data-level={share >= 100 ? "warn" : undefined} /></>;
}

function PolicyRow({row}: {readonly row: CreditTableRow}) {
  const enhanced = useEnhanced(); const [editing, setEditing] = useState(false); const [hasDraft, setHasDraft] = useState(false); const {control, state} = row;
  const disclosure = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {if (disclosure.current) setEditing(disclosure.current.open);}, []);
  const trigger = useRef<HTMLElement | null>(null);
  const editor = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {if (editing && document.activeElement === trigger.current) editor.current?.querySelector<HTMLElement>("select")?.focus();}, [editing]);
  const surface = control.id.split("-").at(-1);
  const inherit: Confirmation = {primary: `去掉 ${control.personLabel} 的个人 ${control.clientLabel} 额度，改用组织默认？`, details: "已用量不会重置。"};
  const { today } = row;
  return <>
    <tr data-credit-user={control.personId} data-credit-surface={surface} data-credit-mode={state?.mode}>
      <th scope="row" className="name">{control.clientLabel}</th>
      <td data-phone={state?.mode === "limited" && state.monthly_allowance ? "lead" : undefined} data-credit-source={state?.source ?? "unread"} data-credit-used={state?.consumed_credits}>{state ? <Used state={state} label={control.clientLabel} /> : <span className="quiet" role="alert">暂时无法读取</span>}
        {state?.source === "personal" ? <p className="sub">个人额度</p> : null}</td>
      <td data-label={row.connections.length ? "连接" : undefined} className={row.connections.length ? undefined : "quiet"} data-access-client={surface} data-access-state={row.keyAccess}>{row.connections.length
        ? row.connections.map((connection, index) => <Fragment key={index}>{index ? "、" : ""}{connection.href ? <a className="link" href={connection.href} data-dashboard-link="">{connection.label}</a> : connection.label}</Fragment>)
        : row.keyAccess === "none" ? "没有有效密钥" : row.keyAccess === "expired" ? "密钥已过期" : today ? "未选择连接" : "连接暂时无法读取"}</td>
      {today ? <><td className="num" data-label="今天的请求" data-requests-today={today.requests}>{today.requests ? <><a className="link" href={today.href} data-dashboard-link="" aria-label={`${control.clientLabel} 今天的 ${formatNumber(today.requests)} 次请求`}>{formatNumber(today.requests)}</a>{today.failed ? <> <span className="sub nowrap">其中 {formatNumber(today.failed)} 次失败</span></> : null}</> : null}</td>
        <td data-phone="wide" data-refusals-today="">{today.exceptions.map(exception => <p key={exception.label}><StateWord {...exception} /></p>)}</td></>
        : <td colSpan={2} data-phone="wide" className="quiet" data-read-state="unknown">今天的请求暂时无法读取</td>}
      <td className="act" data-phone="top">{state ? <><details ref={disclosure} id={`credit-${surface}`} className="credit-policy-disclosure" open={editing} onToggle={event => setEditing(event.currentTarget.open)}>
        <summary ref={trigger} className="link" role="button" aria-expanded={enhanced ? editing : undefined} aria-label={`调整 ${control.clientLabel} 额度`} aria-controls={`${control.id}-editor`}>调整额度</summary></details>{!editing && hasDraft ? <span className="sub" data-task-draft-indicator="" role="status">有未保存的修改</span> : null}</> : null}</td>
    </tr>
    {state ? <tr className="credit-editor-row"><td colSpan={6}><div ref={editor} id={`${control.id}-editor`} className="credit-editor" data-credit-editor-state={editing ? "open" : "closed"}>
      <CreditPolicyForm control={control} initialMode={control.mode === "disabled" ? "limited" : control.mode} onDraft={setHasDraft}
        onCancel={() => {setEditing(false); trigger.current?.focus({preventScroll: true});}}/>
      {state.source === "personal" ? <form className="inline-form" method="post" action={control.action} data-action="credit-inherit" {...confirmationAttributes(inherit)}><ConfirmationFallback message={inherit.primary} details={inherit.details}/><ExpectedPolicy control={control}/><input type="hidden" name="action" value="inherit"/><input type="hidden" name="return" value={control.returnHref}/><input type="hidden" name="confirm" value="1"/><Button type="submit" variant="outline">使用组织默认</Button></form> : null}
    </div></td></tr> : null}
  </>;
}

export function CreditTableView({rows}: {readonly rows: readonly CreditTableRow[]}) {
  return <table className="ledger person-credits" aria-label="各服务的额度"><thead><tr>
    <th scope="col">服务</th><th scope="col">本月已用</th><th scope="col">使用的连接</th><th scope="col" className="num">今天的请求</th><th scope="col">今天被拒</th><th scope="col" aria-label="操作" />
  </tr></thead><tbody>{rows.map(row => <PolicyRow key={row.control.id} row={row}/>)}</tbody></table>;
}

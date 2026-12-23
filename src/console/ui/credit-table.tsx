import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { CreditPolicyControl } from "./models";
import { CreditPolicyForm, ExpectedPolicy } from "./forms";
import { useEnhanced } from "./use-enhanced";
import { Button } from "./components/button";
import { Progress } from "./components/progress";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/table";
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
  readonly connections: ReadonlyArray<{ readonly label: string; readonly href: string | null; /** Its state while it does not serve. */ readonly issue: string | null }>;
  /** Today through this service: requests, failures or refusals. */
  readonly word: { readonly tone: "ok" | "bad" | "warn" | "no"; readonly label: string };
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
  const cap = !state ? "无法读取" : state.mode === "limited" ? state.monthly_allowance === null ? "无法读取" : `每月 ${formatNumber(state.monthly_allowance)}` : state.mode === "unlimited" ? "不限" : "已停用";
  const limited = state?.mode === "limited" && state.monthly_allowance !== null;
  const share = limited && state.monthly_allowance! > 0 ? Math.min(100, Math.max(0, state.consumed_credits / state.monthly_allowance! * 100)) : null;
  return <>
    <TableRow data-credit-user={control.personId} data-credit-surface={surface} data-credit-mode={state?.mode}>
      <TableCell><strong>{control.clientLabel}</strong></TableCell>
      <TableCell data-label="额度"><span className="two-line" data-credit-source={state?.source ?? "unread"}><span data-credit-cap="">{cap}</span>
        {state?.source === "personal" ? <span className="caption">个人额度</span> : null}</span></TableCell>
      <TableCell data-label="本月已用"><span className="two-line"><span data-credit-used="">{!state ? "无法读取" : limited ? `${formatNumber(state.consumed_credits)} / ${formatNumber(state.monthly_allowance!)}` : formatNumber(state.consumed_credits)}</span>
        {share !== null ? <Progress aria-label={`${control.clientLabel} 本月已用额度占比`} value={share} data-full={share >= 100 ? "true" : undefined}/> : null}</span></TableCell>
      <TableCell data-label="连接" data-access-client={surface} data-access-state={row.keyAccess}>{row.connections.length ? <span className="two-line">{row.connections.map((connection, index) => <Fragment key={index}>{connection.href
        ? <a href={connection.href} data-dashboard-link="">{connection.label}</a> : <span>{connection.label}</span>}
        {connection.issue ? <StateWord tone="bad" label={connection.issue} data-connection-issue=""/> : null}</Fragment>)}</span>
        : <span className="muted">{row.keyAccess === "none" ? "没有有效密钥" : row.keyAccess === "expired" ? "密钥已过期" : "没有绑定"}</span>}</TableCell>
      <TableCell data-label="今天"><StateWord tone={row.word.tone} label={row.word.label}/></TableCell>
      <TableCell data-label="操作">{state ? <><details ref={disclosure} id={`credit-${surface}`} className="credit-policy-disclosure" open={editing} onToggle={event => setEditing(event.currentTarget.open)}>
        <summary ref={trigger} className="text-link" role="button" aria-expanded={enhanced ? editing : undefined} aria-label={`调整 ${control.clientLabel} 额度`} aria-controls={`${control.id}-editor`}>调整</summary></details>{!editing && hasDraft ? <span className="caption" data-task-draft-indicator="" role="status">有未保存的修改</span> : null}</>
        : <span role="alert">读取失败</span>}</TableCell>
    </TableRow>
    {state ? <TableRow className="credit-editor-row"><TableCell colSpan={6}><div ref={editor} id={`${control.id}-editor`} className="credit-editor" data-credit-editor-state={editing ? "open" : "closed"}>
      <CreditPolicyForm control={control} initialMode={control.mode === "disabled" ? "limited" : control.mode} onDraft={setHasDraft}
        onCancel={() => {setEditing(false); trigger.current?.focus({preventScroll: true});}}/>
      {state.source === "personal" ? <form className="inline-form" method="post" action={control.action} data-action="credit-inherit" {...confirmationAttributes(inherit)}><ConfirmationFallback message={inherit.primary} details={inherit.details}/><ExpectedPolicy control={control}/><input type="hidden" name="action" value="inherit"/><input type="hidden" name="return" value={control.returnHref}/><input type="hidden" name="confirm" value="1"/><Button type="submit" variant="outline">使用组织默认</Button></form> : null}
    </div></TableCell></TableRow> : null}
  </>;
}

export function CreditTableView({rows}: {readonly rows: readonly CreditTableRow[]}) {
  return <Table scrollLabel="各服务的额度" className="person-credit-table" aria-label="各服务的额度"><TableHeader><TableRow>
    <TableHead>服务</TableHead><TableHead>额度</TableHead><TableHead>本月已用</TableHead><TableHead>连接</TableHead><TableHead>今天</TableHead><TableHead><span className="sr-only">操作</span></TableHead>
  </TableRow></TableHeader><TableBody>{rows.map(row => <PolicyRow key={row.control.id} row={row}/>)}</TableBody></Table>;
}

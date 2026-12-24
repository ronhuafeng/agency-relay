import type { ReactNode } from "react";
import { formatLatency, formatNumber, formatOperatorInstant } from "../format";
import { serviceLabel } from "../client-setup";
import { chargeText, listedResult, outcomeSentence, type RequestCharge } from "../request-outcome";
import type { RequestRecord } from "../request-records";
import { TaskLink } from "./chrome";
import { Icon } from "./icon";
import { StateWord } from "./state-word";

/** What the organization's and a member's request records have in common: the row and the record. */

/** A listed record: its time opens it, and a failure states its cause. `children`: the cells that say whose and what. */
export function RequestRow({ row, href, children }: { readonly row: RequestRecord; readonly href: string; readonly children: ReactNode }) {
  const failed = row.status === "error";
  return <tr data-request-record={row.id}>
    <th scope="row" className="request-time"><TaskLink id={`request-${row.id}`} className="link nowrap" href={href} data-row-link=""><time dateTime={row.at} title={row.at}>{row.at.slice(5, 10)} {row.at.slice(11, 19)}</time></TaskLink></th>
    {children}
    <td className={failed ? undefined : "request-ok"} data-phone={failed ? "wide" : undefined}><StateWord {...listedResult(row)} /></td>
    <td className="num request-latency" data-phone={failed && row.latencyMs === null ? "spacer" : undefined}>{row.latencyMs === null ? null : formatLatency(row.latencyMs)}</td>
  </tr>;
}

export function RequestOperation({ row, via }: { readonly row: RequestRecord; readonly via: string }) {
  return <td className="request-operation">{row.operation}<p className="sub">{serviceLabel(row.surface)}，{via}</p></td>;
}

export function recordIdentity(record: RequestRecord): string {
  return `${serviceLabel(record.surface)}，${formatOperatorInstant(record.at, "second")}`;
}

export function OutcomeNote({ record }: { readonly record: RequestRecord }) {
  const failed = record.failure !== null;
  return <p className={failed ? "note bad" : "note"} data-request-result={record.status} data-upstream-status={record.upstreamStatus ?? "unrecorded"}
    data-error-code={record.errorCode ?? undefined} data-outcome-reason={record.failure?.kind}>
    {failed ? <Icon name="close" /> : null}<span>{outcomeSentence(record)}</span></p>;
}

/** `fact` and `state` are stable hooks; label and value are copy. */
export function Fact({ label, fact, state, quiet, mono, charge, children }: { readonly label: string; readonly charge?: "counted" | "not-counted" | "unknown"; readonly fact?: string; readonly state?: string; readonly quiet?: boolean; readonly mono?: boolean; readonly children: ReactNode }) {
  return <div data-fact={fact} data-fact-state={state}><dt>{label}</dt><dd className={quiet ? "quiet" : mono ? "mono" : undefined} data-request-charge={charge}>{children}</dd></div>;
}

export function LatencyFact({ record }: { readonly record: RequestRecord }) {
  return <Fact label="耗时" fact="latency" state={record.latencyMs === null ? "unrecorded" : String(record.latencyMs)} quiet={record.latencyMs === null}>{formatLatency(record.latencyMs)}</Fact>;
}

/** `detailed`: also the cached and the reasoning tokens. */
export function TokenFact({ record, detailed }: { readonly record: RequestRecord; readonly detailed?: boolean }) {
  const { tokens, inputTokens, cachedTokens, outputTokens, reasoningTokens } = record;
  const parts = ([["输入", inputTokens], ["缓存输入", detailed ? cachedTokens : null], ["输出", outputTokens], ["推理", detailed ? reasoningTokens : null]] as const)
    .flatMap(([label, value]) => value === null ? [] : [`${label} ${formatNumber(value)}`]);
  const unrecorded = tokens === null && !parts.length;
  return <Fact label="令牌" fact="tokens" state={tokens === null ? "unrecorded" : String(tokens)} quiet={unrecorded}>
    {unrecorded ? "未记录" : `${tokens === null ? "总数未记录" : formatNumber(tokens)}${parts.length ? `（${parts.join("，")}）` : ""}`}</Fact>;
}

export function ChargeFact({ charge }: { readonly charge: RequestCharge }) {
  return <Fact label="额度" fact="admission" charge={charge === "free" ? "not-counted" : charge && charge !== "unavailable" ? "counted" : "unknown"} state={charge === null ? "none" : typeof charge === "string" ? charge : `charged:${charge.credits}`}>{chargeText(charge)}</Fact>;
}

import { Fragment, type ReactNode } from "react";
import { creditStateEntitlesIssuance, type SurfaceCreditState } from "../../auth/credits";
import type { KeyLifecycle } from "../../auth/key-state";
import { surfaceOf, type SurfaceId } from "../../plans/execution-plans";
import { PRODUCT_ACCESS } from "../client-setup";
import type { ConsolePeopleModel } from "../dashboard-data";
import { denialReason, denialTone } from "../denial-reasons";
import { formatNumber, formatRecentInstant, spaceMixed } from "../format";
import { keyStateWord } from "../key-label";
import { allowanceStop } from "../member-data";
import { connectionCondition } from "./access-options";
import { DashLink } from "./chrome";
import { credentialHref } from "./href";
import { StateWord } from "./state-word";

/** Pieces the account list, the account pages and the key pages of Members and services share. */

/** The refusals whose cause is the key's connection, not the account's allowance or the request. */
const CONNECTION_REASONS: ReadonlySet<string> = new Set(["reauth_required", "credential_inactive", "credential_paused", "missing_credential_token",
  "codex_token_refresh_failed", "grok_token_refresh_failed", "personal_connection_unavailable", "personal_codex_unavailable", "xai_access_denied"]);

interface ServiceIssue { readonly tone: "bad" | "warn"; readonly word: string }
/** `href`: absent for a member's own connection, whose name and state only that member sees. `issue`: why it does not serve. */
export interface ServiceConnection { readonly label: string; readonly href: string | null; readonly issue: ServiceIssue | null }
/** One service of the account or key on the page: today's figures, and whether what refused them still does. */
export interface ServiceToday {
  readonly surface: SurfaceId;
  readonly label: string;
  readonly requests: number;
  readonly failed: number;
  readonly denied: number;
  readonly reason: string;
  /** The cause of the refusals holds now. A raised allowance or a repaired connection leaves them as a plain fact. */
  readonly holding: boolean;
  readonly connections: readonly ServiceConnection[];
  readonly allowance: SurfaceCreditState | undefined;
}

export function servicesToday(model: ConsolePeopleModel): readonly ServiceToday[] | null {
  return model.today?.map(row => {
    const allowance = model.creditStates?.find(state => surfaceOf(state.surface_grant) === row.surface);
    const connections = row.connections.map((connection): ServiceConnection => {
      if (connection.personal) return { label: "个人连接", href: null, issue: null };
      const permitted = row.surface !== "xai" || model.xaiAccess === null || model.xaiAccess.some(access => access.credential_id === connection.id && access.granted);
      const condition = connectionCondition(connection, permitted, model.nowMs);
      return { label: connection.label, href: credentialHref(connection.source, connection.id),
        issue: condition.serving ? null : { tone: condition.state === "not-permitted" ? "warn" : "bad", word: condition.status } };
    });
    const reason = row.topReason ?? "";
    const holding = row.denied > 0 && (CONNECTION_REASONS.has(reason) ? reason === "xai_access_denied" && model.xaiAccess === null || connections.some(connection => connection.issue || connection.href === null)
      : !allowance ? true : reason === "surface_credit_exhausted" ? allowanceStop(allowance) !== null : reason === "surface_disabled" ? !creditStateEntitlesIssuance(allowance) : true);
    return { surface: row.surface, label: PRODUCT_ACCESS[row.surface].label, requests: row.requests, failed: row.failed, denied: row.denied, reason, holding, connections, allowance };
  }) ?? null;
}

export interface ServiceException { readonly tone: "bad" | "warn" | "no"; readonly label: string }
/** What refuses the service's requests: today's refusals, then a connection that does not serve where they do not say so.
 * `inUse`: the account and key may be used at all; where they may not, nothing here is left to fix. */
export function serviceExceptions(service: ServiceToday, inUse: boolean, counted: (count: string) => string): readonly ServiceException[] {
  const broken = service.connections.filter(connection => connection.issue !== null);
  const told = service.denied > 0 && service.holding && CONNECTION_REASONS.has(service.reason) && broken.length < 2;
  return [
    ...(service.denied ? [{ tone: inUse && service.holding ? denialTone(service.reason) : "no" as const, label: `${counted(`至少 ${formatNumber(service.denied)} 次`)}，${denialReason(service.reason)}` }] : []),
    ...(told ? [] : broken.map(({ label, issue }) => ({ tone: inUse ? issue!.tone : "no" as const, label: service.connections.length > 1 ? spaceMixed(`${label}${issue!.word}`) : issue!.word })))
  ];
}

/** Why the service's requests are refused, in a sentence that names a shared connection to repair and leads to it. */
export function RefusalCause({ service }: { readonly service: ServiceToday }) {
  const broken = CONNECTION_REASONS.has(service.reason) ? service.connections.filter(connection => connection.issue !== null && connection.href !== null) : [];
  return broken.length === 0 ? <>{spaceMixed(`${service.label} ${denialReason(service.reason)}`)}</>
    : <>{service.label} 使用的{broken.map((connection, index) => <Fragment key={connection.href}>{index ? "、" : ""}<DashLink href={connection.href!}>{connection.label}</DashLink>{connection.issue!.word}</Fragment>)}</>;
}

/** A part of a page that could not be read, with the way to read it again. */
export function Unread({ href, children, ...hooks }: { readonly href: string; readonly children: ReactNode; readonly "data-service-impact-state"?: string; readonly "data-service-owner-state"?: string }) {
  return <p className="sheet-body" role="alert" data-read-state="unknown" {...hooks}><span>{children}<a href={href}>重新读取</a></span></p>;
}

/** Several facts as one phrase. */
export function joined(parts: readonly ReactNode[], separator = "，"): ReactNode {
  return parts.map((part, index) => <Fragment key={index}>{index ? separator : ""}{part}</Fragment>);
}

/** A recent instant in a column headed with its zone: 今天 and the time, or the day and the time. */
export function recentInstant(value: string, nowMs: number): string {
  const now = new Date(nowMs);
  return `${value.slice(0, 10) === now.toISOString().slice(0, 10) ? "今天 " : ""}${formatRecentInstant(value, now, "")}`;
}

type ListedKey = { readonly name: string; readonly key_prefix: string; readonly expires_at: string };
/** Names under which `keys` cannot be told apart, so each also shows its prefix. */
export function repeatedNames(keys: readonly ListedKey[]): ReadonlySet<string> {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const { name } of keys) (seen.has(name) ? repeated : seen).add(name);
  return repeated;
}
/** When the key ends. A key that works is its date alone; any other says what it is. */
export function KeyEnd({ lifecycle, expiresAt, nowMs }: { readonly lifecycle: Pick<KeyLifecycle, "state">; readonly expiresAt: string; readonly nowMs: number }) {
  const word = keyStateWord(lifecycle, expiresAt, nowMs), date = expiresAt.slice(0, 10);
  return <span data-key-state={word.hook}>{word.tone === "ok" ? date : word.hook === "revoked" ? <StateWord tone="no" label={word.label} />
    : word.hook === "paused" ? <StateWord tone="no" label={`已暂停，${date} 到期`} /> : <StateWord tone={word.tone} label={`${word.label}，${date}`} />}</span>;
}

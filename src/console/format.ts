import { parseIsoMillis } from "../crypto";
import type { AccountKind } from "../auth/types";
import type { CreditPolicyMode } from "./ui/models";

const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const PRESENTATION_CODE_POINT_LIMIT = 256;

/** Visible text limit. Does not escape HTML. */
export function presentText(value: string): string {
  const codePoints = Array.from(value);
  if (codePoints.length <= PRESENTATION_CODE_POINT_LIMIT) return value;
  return `${codePoints.slice(0, PRESENTATION_CODE_POINT_LIMIT - 1).join("")}…`;
}

export function formatNumber(value: number): string {
  return NUMBER_FORMAT.format(value);
}

/** Operator-facing UTC instant, to the minute or the second. Invalid values stay as stored. */
export function formatOperatorInstant(value: string, precision: "minute" | "second" = "minute"): string {
  const millis = parseIsoMillis(value);
  if (millis === undefined) return value;
  const iso = new Date(millis).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, precision === "second" ? 19 : 16)} UTC`;
}

export function formatOperatorInstantOrDash(value: string | null | undefined): string {
  if (!value) return "—";
  return formatOperatorInstant(value);
}

/** An account as the users table holds it: every human has a mailbox, every service account a name. */
export interface PersonIdentity {
  readonly account_kind: AccountKind;
  readonly email: string | null;
  readonly display_name: string | null;
}

/** Visible person: a human by login mailbox, a service account by its name. */
export function personLabel(person: PersonIdentity): string {
  const label = person.account_kind === "service" ? person.display_name : person.email;
  if (label === null) throw new Error(`A ${person.account_kind} account has no ${person.account_kind === "service" ? "name" : "mailbox"}`);
  return label;
}

/** A member's own ChatGPT connection, with the account it signs in to when the last sign-in reported one. */
export function personalConnectionLabel({ label, email }: { readonly label: string; readonly email: string | null }): string {
  return email ? `${label}（${email}）` : label;
}

export function formatUsdTicks(ticks: number): string {
  if (!Number.isSafeInteger(ticks) || ticks < 0) return "超出精确范围";
  const scale = 10_000_000_000n;
  const amount = BigInt(ticks);
  const whole = amount / scale;
  const fractional = String(amount % scale).padStart(10, "0").replace(/0+$/, "");
  return fractional ? `$${whole}.${fractional}` : `$${whole}`;
}

/** One column width. Exact tick text stays on formatUsdTicks. */
export function formatUsdColumn(ticks: number): string {
  if (!Number.isSafeInteger(ticks) || ticks < 0) return "超出精确范围";
  const scale = 10_000_000_000n;
  const places = 4n;
  const unit = scale / 10n ** places;
  const amount = BigInt(ticks);
  const rounded = (amount + unit / 2n) / unit;
  if (amount > 0n && rounded === 0n) return "<$0.0001";
  const whole = rounded / 10n ** places;
  const fraction = String(rounded % 10n ** places).padStart(Number(places), "0");
  return `$${whole}.${fraction}`;
}

const USAGE_SECONDS_FORMAT = new Intl.NumberFormat("en-US", {maximumFractionDigits: 3});
export function formatUsageSeconds(value: number): string { return `${USAGE_SECONDS_FORMAT.format(value)} 秒`; }

/** How long a recorded request took. */
export function formatLatency(ms: number | null): string {
  if (ms === null) return "未记录";
  return ms < 1000 ? `${formatNumber(ms)} ms` : `${(ms / 1000).toFixed(1)} 秒`;
}

/** An allowance policy in words. */
export function creditPolicyText(mode: CreditPolicyMode, allowance: number | string | null): string {
  return mode === "unlimited" ? "不限" : mode === "disabled" ? "停用" : `每月 ${formatNumber(Number(allowance ?? 0))}`;
}

/**
 * A recent instant as a reader scans it: the time alone today, month-day and time this year,
 * the full date otherwise. Always UTC, as every console time is.
 */
export function formatRecentInstant(value: string, now: Date, suffix = " UTC"): string {
  const millis = parseIsoMillis(value);
  if (millis === undefined) return value;
  const iso = new Date(millis).toISOString(), today = now.toISOString();
  if (iso.slice(0, 10) === today.slice(0, 10)) return `${iso.slice(11, 16)}${suffix}`;
  if (iso.slice(0, 4) === today.slice(0, 4)) return `${iso.slice(5, 10)} ${iso.slice(11, 16)}${suffix}`;
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}${suffix}`;
}

const CJK = "\\u3400-\\u9fff\\uf900-\\ufaff";
/** One space between Chinese and Latin text in a composed sentence, never inside either. */
export function spaceMixed(text: string): string {
  return text
    .replace(new RegExp(`([${CJK}])([A-Za-z0-9@])`, "g"), "$1 $2")
    .replace(new RegExp(`([A-Za-z0-9.])([${CJK}])`, "g"), "$1 $2")
    .replace(/ {2,}/g, " ");
}

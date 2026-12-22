import { parseIsoMillis } from "../crypto";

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

/** Visible person. Service labels are display metadata; human mailboxes remain login identities. */
export function personLabel(person: { readonly id: string; readonly email?: string | null; readonly account_kind?: string; readonly display_name?: string | null } | null | undefined, fallback = "未记录账号"): string {
  if (person?.account_kind === "service" && person.display_name) return person.display_name;
  const email = person?.email?.trim();
  if (email) return email;
  const id = person?.id.trim();
  return id || fallback;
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

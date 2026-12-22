/** An explicit confirmation: the form field `confirm=1` or the JSON member `"confirm": true`. */
export function isConfirmValue(value: unknown): boolean {
  return value === true || value === "1";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function headerMediaType(value: string | null | undefined): string {
  return value?.split(";", 1)[0]?.trim() ?? "";
}

export function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function utcDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function utcDayStart(day: string): string {
  return day + "T00:00:00.000Z";
}

export function nextUtcDayStart(day: string): string {
  return new Date(Date.parse(utcDayStart(day)) + 86_400_000).toISOString();
}

export function isUtcCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && utcDay(parsed) === value;
}

export function nonNegativeIntegerOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function firstString(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "";
}

export function looksLikeJson(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

export function d1ChangeCount(result: unknown): number {
  if (!result || typeof result !== "object" || !("meta" in result)) return 0;
  const changes = (result as { meta?: { changes?: number } }).meta?.changes;
  return typeof changes === "number" ? changes : 0;
}

export function nonNegativeIntegerOrZero(value: number | null | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

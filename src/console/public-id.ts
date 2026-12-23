import { isUtcCalendarDay } from "../records";

/** A public identifier: never a key, provider token or bearer value. Also used by the
 * native request filter, whose HTML pattern uses Unicode set syntax. */
export const PUBLIC_ID_PATTERN = /(?!(?:[Cc][Ff][Ww][Dd]_|[Ss][Kk]-|[Bb][Ee][Aa][Rr][Ee][Rr]))[A-Za-z0-9][A-Za-z0-9_.:\-]{0,127}/.source;
const publicId = new RegExp("^(?:" + PUBLIC_ID_PATTERN + ")$");
export function isSafePublicId(value: string): boolean {
  return publicId.test(value);
}
/** An account ID as a page path names it. Older ones are free text, spaces included. */
export function isAccountPathId(value: string): boolean {
  return /^(?!cfwd_|sk-|bearer)[^\u0000-\u001f\u007f/\\%\ufffd]{1,128}$/i.test(value);
}
export function isUtcDay(value: string): boolean {
  return isUtcCalendarDay(value) && value <= "9998-12-31";
}
/** An operation id as a console address names it: a declared id, or an unconnected capability's
 * `id:reference`. Whether it names an operation is the catalog's lookup. */
export function isOperationId(value: string): boolean {
  return /^[a-z0-9][a-z0-9._:/-]{0,127}$/.test(value);
}

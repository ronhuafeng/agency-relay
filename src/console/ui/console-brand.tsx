/** The drawn mark: the console draws it in its header, the offline page inline. */
export const BRAND_MARK = `<svg viewBox="0 0 32 32" width="32" height="32" fill="currentColor"><path d="M4 26 14 6h5L9 26zm10 0 3-6h5l-3.5-7 2.5-5L30 26z"/></svg>`;

export function ConsoleBrand() {
  return <a className="brand" href="/" aria-label="Agency Relay 首页"><span className="brand-mark" aria-hidden="true" dangerouslySetInnerHTML={{__html: BRAND_MARK}}/><strong>Agency Relay</strong></a>;
}

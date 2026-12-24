import type { ComponentProps, ReactNode } from "react";
import type { RecordView } from "../catalog-data";
import { Icon } from "./icon";
import { EXCEPTION_GLYPH, StateWord, type Tone } from "./state-word";

/** What the administrator's 接口目录 and the member's 接口 draw the same way. */

/** An operation's latest record; one without any leaves its place empty. */
export function LatestRecord({ record }: { readonly record: RecordView }) {
  return <span data-record-state={record.state}>{record.at ? <StateWord tone={record.tone} label={record.label} /> : null}</span>;
}

/** One line above a list or an operation: what stops it, or what the reader should know first. */
export function CatalogNote({ tone, children, ...hooks }: { readonly tone: Tone } & Omit<ComponentProps<"div">, "className">) {
  const glyph = EXCEPTION_GLYPH[tone];
  return <div {...hooks} className={glyph ? `note ${tone}` : "note"}>{glyph ? <Icon name={glyph} /> : null}{children}</div>;
}

/** An operation as a ledger names it: its name, what sets it apart, then its method and path. */
export function OperationName({ name, path, marks, href, blocked = false }: {
  readonly name: string;
  readonly path: string;
  readonly marks: readonly string[];
  readonly href: string | null;
  readonly blocked?: boolean;
}) {
  const className = blocked ? "name quiet" : "name";
  return <>
    {href ? <a className={className} href={href} data-dashboard-link="" data-task-link="" data-row-link="narrow">{name}</a> : <span className={className}>{name}</span>}
    {marks.map(mark => <span key={mark} className="sub nowrap catalog-mark">{mark}</span>)}
    <p className="sub mono">{path}</p>
  </>;
}

/** One group of the directory: its name, then its capabilities. */
export function CapabilityBand({ id, name, note, children }: { readonly id: string; readonly name: string; readonly note?: ReactNode; readonly children: ReactNode }) {
  return <div className="index-band" data-group={id}><div><h2>{name}</h2>{note}</div><ul>{children}</ul></div>;
}

/** The text search of a catalog: Enter submits it. */
export function OperationSearch({ q, placeholder }: { readonly q: string; readonly placeholder: string }) {
  // No form-state restore: after Back the box must show the filter the page applies, not text typed before leaving.
  return <label className="search"><Icon name="search" /><input type="search" name="q" defaultValue={q} maxLength={256} placeholder={placeholder} aria-label="查找操作" autoComplete="off" /></label>;
}

/** Drops the filters, where any is applied. */
export function ClearFilter({ href }: { readonly href: string | null }) {
  return href === null ? null : <a className="link catalog-clear" href={href} data-dashboard-link="" data-filter-clear="">清除</a>;
}

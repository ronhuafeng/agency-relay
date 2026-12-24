import type { ReactNode } from "react";
import { DashLink, TaskLink } from "./chrome";

/** An ancestor of the page. `closes`: the link returns to where the list was left. */
export interface CrumbStep { readonly label: string; readonly href: string; readonly closes?: boolean }

/** The pages above this one. The h1 below names the page itself, so the crumb does not. */
export function Crumb({ steps }: { readonly steps: readonly CrumbStep[] }) {
  return <nav className="crumb" aria-label="位置">
    {steps.map(({ label, href, closes }) => <DashLink key={href} href={href} data-task-close={closes ? "" : undefined}>{label}</DashLink>)}
  </nav>;
}

/** The top of every page: its one h1, what identifies the object where the name does not, and its actions. */
export function PageHead({ title, titleId, identity, actions, actionsLabel }: {
  readonly title: ReactNode;
  readonly titleId?: string;
  readonly identity?: ReactNode;
  readonly actions?: ReactNode;
  readonly actionsLabel?: string;
}) {
  return <header className="page-head">
    <h1 id={titleId}>{title}</h1>
    {identity ? <span className="identity">{identity}</span> : null}
    {actions ? <div className="page-actions" role={actionsLabel ? "group" : undefined} aria-label={actionsLabel}>{actions}</div> : null}
  </header>;
}

export interface Choice { readonly label: ReactNode; readonly href: string; readonly current: boolean; readonly count?: ReactNode; readonly id?: string }

/** One of a few ranges or units, as links: each choice is a URL a server read answers. */
export function Segment({ label, options }: { readonly label: string; readonly options: readonly Choice[] }) {
  return <nav className="segment" aria-label={label}>{options.map(option => <DashLink key={option.href} href={option.href} data-choice={option.id} aria-current={option.current ? "true" : undefined}>{option.label}</DashLink>)}</nav>;
}

/** Links that narrow the list below them, each with its count when it was read. */
export function Filters({ label, options }: { readonly label: string; readonly options: readonly Choice[] }) {
  return <nav className="filters" aria-label={label}>{options.map(option => <TaskLink key={option.href} href={option.href} data-choice={option.id} aria-current={option.current ? "true" : undefined}>{option.label}{option.count === undefined || option.count === null ? null : <span>{option.count}</span>}</TaskLink>)}</nav>;
}

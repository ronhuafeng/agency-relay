import type { ReactNode } from "react";
import { adminHref } from "./href";
import { Icon } from "./icon";

/**
 * The top of every object page (account, key, connection, tool service): the path back, then the
 * object's head. The object's name is the page's one h1, with its state and identity on the same
 * line and its actions beside them; notes and facts follow below. The crumb already says where the
 * page is, so the head does not repeat the list's name.
 */

type Crumb = { readonly label: string; readonly href?: string };
const PEOPLE_ROOT: Crumb = { label: "成员与服务", href: adminHref("people") };

/** Where an object page sits: its list page, then the object. `closes`: the list link returns to where the list was left. */
export function ObjectCrumb({ root = PEOPLE_ROOT, trail, closes }: { readonly root?: Crumb; readonly trail: ReadonlyArray<Crumb>; readonly closes?: boolean }) {
  return <nav className="object-crumb" aria-label="位置"><a href={root.href} data-dashboard-link="" data-task-close={closes ? "" : undefined}>{root.label}</a>
    {trail.map(step => <span key={step.label}><Icon name="arrow" />{step.href ? <a href={step.href} data-dashboard-link="">{step.label}</a> : <span aria-current="page">{step.label}</span>}</span>)}</nav>;
}

export function ObjectHead({ name, titleId, state, meta, actions, actionsLabel, children, className }: {
  readonly name: ReactNode;
  readonly titleId?: string;
  /** The state word: what the object can do now. */
  readonly state?: ReactNode;
  /** What kind of object it is and how it is identified, where the crumb does not say. */
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly actionsLabel?: string;
  /** Notes and facts, below the title line. */
  readonly children?: ReactNode;
  readonly className?: string;
}) {
  return <section className={className ? `sheet span-12 object-head ${className}` : "sheet span-12 object-head"} aria-label="状态与动作">
    <div className="object-title"><h1 id={titleId}>{name}</h1>{state}{meta ? <span className="object-meta">{meta}</span> : null}</div>
    {actions ? <div className="object-actions" role={actionsLabel ? "group" : undefined} aria-label={actionsLabel}>{actions}</div> : null}
    {children}
  </section>;
}

import type { ReactNode } from "react";
import { Icon, type IconName } from "../icon";
import { Button } from "./button";

/** One object's rarely used actions. A native popover, so the forms in it work before and without the client. */
export function ActionMenu({ id, name, children }: { readonly id: string; readonly name: string; readonly children: ReactNode }) {
  return <div>
    <Button type="button" variant="ghost" popoverTarget={id} aria-label={`管理 ${name}`}>管理<Icon name="expand" /></Button>
    <div id={id} popover="auto" data-slot="action-menu" role="group" aria-label={`管理 ${name}`}>{children}</div>
  </div>;
}

interface ActionMenuItemProps {
  readonly icon: IconName;
  /** Ends access: red text here, the filled button only in its confirmation. */
  readonly danger?: boolean;
  /** Opens a page or a form in the page; without it the item submits the form around it. */
  readonly href?: string;
  /** Why the action cannot be used now. The item stays in the menu, disabled, and says so. */
  readonly blocked?: string | null;
  readonly children: ReactNode;
}

export function ActionMenuItem({ icon, danger = false, href, blocked, children }: ActionMenuItemProps) {
  const hooks = { "data-slot": "dropdown-menu-item", "data-variant": danger ? "danger" : undefined } as const;
  const content = <><Icon name={icon} />{blocked ? <span>{children}<small>{blocked}</small></span> : children}</>;
  return href && !blocked ? <a {...hooks} href={href} data-dashboard-link="" data-task-link="">{content}</a>
    : <button type="submit" {...hooks} disabled={blocked ? true : undefined}>{content}</button>;
}

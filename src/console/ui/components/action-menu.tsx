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

/** Submits the form around it. `danger` ends access: red text here, the filled button only in its confirmation. */
export function ActionMenuItem({ icon, danger = false, children }: { readonly icon: IconName; readonly danger?: boolean; readonly children: ReactNode }) {
  return <button type="submit" data-slot="dropdown-menu-item" data-variant={danger ? "danger" : undefined}><Icon name={icon} />{children}</button>;
}

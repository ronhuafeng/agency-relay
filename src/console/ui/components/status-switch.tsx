/** A confirmed server-state switch. Native submission preserves no-script support.
 * Do not move the thumb before the existing mutation response confirms the change.
 * The composition supplies the task copy: the accessible name, the confirmation
 * label of the next change and the visible current state. */
export function StatusSwitch({ enabled, label, confirmLabel, stateLabel }: {
  readonly enabled: boolean; readonly label: string; readonly confirmLabel: string; readonly stateLabel: string;
}) {
  const id = useId();
  return <div className="status-switch-control"><Switch id={id} type="submit" checked={enabled} aria-label={label} data-confirm-label={confirmLabel} data-variant={enabled ? "destructive" : "outline"} className="status-switch" /><Label htmlFor={id}>{stateLabel}</Label></div>;
}
import { useId } from "react";
import { Label } from "./label";
import { Switch } from "./switch";

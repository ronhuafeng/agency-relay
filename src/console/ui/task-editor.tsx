import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Field, ConfirmationFallback } from "./fields";
import { SelectView } from "./forms";
import { Icon, type IconName } from "./icon";
import { useEnhanced } from "./use-enhanced";
import type { FieldControl, SelectControl } from "./models";

export interface TaskEditorControl {
  readonly id: string;
  readonly label: string;
  /** The trigger glyph names the task; an edit is the default. */
  readonly icon?: IconName;
  readonly action: string;
  readonly submitLabel: string;
  readonly fields: readonly FieldControl[];
  readonly hidden: Readonly<Record<string, string>>;
  readonly select?: SelectControl;
  readonly confirmation?: string;
  readonly confirmationDetails?: string;
  readonly confirmEmail?: boolean;
  /** Lifecycle state of the key a replacement keeps; "active" means it stays valid until expiry or revocation. */
  readonly replacedKeyState?: string;
  readonly draftKind?: "person";
  readonly draftScope?: string;
}
/** A task stays mounted while collapsed, so drafts and native forms keep their meaning. */
export function TaskEditorView({control}: {readonly control: TaskEditorControl}) {
  const enhanced = useEnhanced(); const [open, setOpen] = useState(control.fields.some(field=>field.invalid));
  const [hasDraft, setHasDraft] = useState(false);
  const disclosure = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {if (disclosure.current) setOpen(disclosure.current.open);}, []);
  const trigger = useRef<HTMLElement | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  useLayoutEffect(() => {
    const current = form.current; if (!current || control.draftKind !== "person") return;
    const listeners = new AbortController();
    const update = (restore: boolean): void => queueMicrotask(() => {
      if (listeners.signal.aborted || !current.isConnected) return;
      const dirty = Boolean(current.querySelector('[data-draft-state]:not([hidden])'));
      setHasDraft(dirty); if (restore && dirty) setOpen(true);
    });
    // The draft owner updates its marker after the input/restore event. Read it
    // at that event's end, without introducing another field or storage model.
    current.addEventListener("input", () => update(false), {signal:listeners.signal});
    current.addEventListener("change", () => update(false), {signal:listeners.signal});
    current.addEventListener("console:restore", () => update(true), {signal:listeners.signal});
    return () => listeners.abort();
  }, [control.draftKind]);
  return <details ref={disclosure} className="task-editor" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <Button asChild variant="ghost"><summary ref={trigger} role="button" aria-label={control.label} aria-expanded={enhanced ? open : undefined}><Icon name={control.icon ?? "edit"}/>{control.label}{!open && hasDraft ? <span className="caption" data-task-draft-indicator="" role="status">有未保存的修改</span> : null}</summary></Button>
    <div>
      <form ref={form} className="board-form task-editor-form" method="post" action={control.action} autoComplete="off" data-dashboard-draft={control.draftKind} data-draft-scope={control.draftScope} data-confirmation={control.confirmation} data-confirmation-details={control.confirmationDetails} data-confirm-email={control.confirmEmail ? "" : undefined} data-replaced-key-state={control.replacedKeyState}>
        {Object.entries(control.hidden).map(([name,value]) => <input key={name} type="hidden" name={name} value={value}/>)}
        {control.fields.map(field => <Field key={field.name} control={field}/>)}
        {control.select ? <SelectView control={control.select}/> : null}
        {control.confirmation ? <ConfirmationFallback message={control.confirmation} details={control.confirmationDetails}/> : null}
        <div className="person-form-actions"><Button type="submit">{control.submitLabel}</Button>{enhanced ? <Button type="button" variant="ghost" onClick={() => {setOpen(false);trigger.current?.focus({preventScroll:true});}}>取消</Button> : null}</div>
      </form>
    </div>
  </details>;
}

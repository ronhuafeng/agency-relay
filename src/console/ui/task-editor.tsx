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
  /** Names the trigger where the visible label depends on its row. */
  readonly accessibleLabel?: string;
  /** The trigger glyph names the task; an edit is the default. */
  readonly icon?: IconName;
  readonly action: string;
  readonly submitLabel: string;
  readonly fields: readonly FieldControl[];
  readonly hidden: Readonly<Record<string, string>>;
  readonly select?: SelectControl;
  /** What the fields decide, below them. */
  readonly hint?: string;
  readonly confirmation?: string;
  readonly confirmationDetails?: string;
  readonly confirmEmail?: boolean;
  /** The confirmation names the connection chosen in the select. */
  readonly confirmCredential?: boolean;
  readonly dataAction?: string;
  /** Why the task cannot be submitted now. */
  readonly blocked?: string;
  /** Lifecycle state of the key a replacement keeps; "active" means it stays valid until expiry or revocation. */
  readonly replacedKeyState?: string;
  readonly draftKind?: "person" | "service-name" | "binding" | "runtime-rename";
  readonly draftScope?: string;
  /** The task is the page's current one: its form stands open as a sheet, and cancelling goes here. */
  readonly cancelHref?: string;
}
/** A task stays mounted while collapsed, so drafts and native forms keep their meaning. */
export function TaskEditorView({control}: {readonly control: TaskEditorControl}) {
  const enhanced = useEnhanced(); const [open, setOpen] = useState(control.fields.some(field=>field.error));
  const [hasDraft, setHasDraft] = useState(false);
  const disclosure = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {if (disclosure.current) setOpen(disclosure.current.open);}, []);
  const trigger = useRef<HTMLElement | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  useLayoutEffect(() => {
    const current = form.current; if (!current) return;
    const listeners = new AbortController();
    // The form's own fields against the values it was given decide the mark, whether or not a draft is kept across pages.
    const given = [...control.fields, ...(control.select ? [control.select] : [])];
    const update = (restore: boolean): void => {
      // Read from the control: form data leaves out a selected option that is disabled.
      const dirty = given.some(field => (current.elements.namedItem(field.name) as HTMLInputElement | HTMLSelectElement).value !== (field.value ?? ""));
      setHasDraft(dirty); if (restore && dirty) setOpen(true);
    };
    current.addEventListener("input", () => update(false), {signal:listeners.signal});
    current.addEventListener("change", () => update(false), {signal:listeners.signal});
    current.addEventListener("console:restore", () => update(true), {signal:listeners.signal});
    return () => listeners.abort();
  }, [control]);
  const editor = <form ref={form} id={control.id} className="board-form task-editor-form" method="post" data-action={control.dataAction} data-confirm-credential={control.confirmCredential ? "" : undefined} action={control.action} autoComplete="off" data-dashboard-draft={control.draftKind} data-draft-scope={control.draftScope} data-confirmation={control.confirmation} data-confirmation-details={control.confirmationDetails} data-confirm-email={control.confirmEmail ? "" : undefined} data-replaced-key-state={control.replacedKeyState}>
      {Object.entries(control.hidden).map(([name,value]) => <input key={name} type="hidden" name={name} value={value}/>)}
      {control.fields.map(field => <Field key={field.name} control={field}/>)}
      {control.select ? <SelectView control={control.select}/> : null}
      {control.hint ? <p className="sub">{control.hint}</p> : null}
      {control.blocked ? <p className="caption">{control.blocked}</p> : null}
      {control.confirmation ? <ConfirmationFallback message={control.confirmation} details={control.confirmationDetails}/> : null}
      <div className="person-form-actions"><Button type="submit" disabled={Boolean(control.blocked)}>{control.submitLabel}</Button>{control.cancelHref ? <Button asChild variant="ghost"><a href={control.cancelHref} data-dashboard-link="" data-task-link="">取消</a></Button>
        : enhanced ? <Button type="button" variant="ghost" onClick={() => {setOpen(false);trigger.current?.focus({preventScroll:true});}}>取消</Button> : null}</div>
    </form>;
  if (control.cancelHref) return <section className="sheet" aria-labelledby={`${control.id}-title`}>
    <div className="sheet-head"><h2 id={`${control.id}-title`}>{control.label}</h2></div>
    <div className="sheet-body">{editor}</div>
  </section>;
  return <details ref={disclosure} className="task-editor" open={open} onToggle={event => {
    setOpen(event.currentTarget.open);
    if (event.currentTarget.open && document.activeElement === trigger.current) form.current?.querySelector<HTMLElement>("input:not([type=hidden]),select")?.focus();
  }}>
    <Button asChild variant="ghost"><summary ref={trigger} role="button" aria-label={control.accessibleLabel ?? control.label} aria-expanded={enhanced ? open : undefined}><Icon name={control.icon ?? "edit"}/>{control.label}{!open && hasDraft ? <span className="caption" data-task-draft-indicator="" role="status">有未保存的修改</span> : null}</summary></Button>
    <div>{editor}</div>
  </details>;
}

import { useEnhanced } from "./use-enhanced";
import { InfoPopover } from "./components/info-popover";
import { Input } from "./components/input";
import { Label } from "./components/label";
import type { FieldControl, InventorySearchControl } from "./models";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "./components/input-group";
import { Icon } from "./icon";
import { useId } from "react";
import { Field as FieldPrimitive, FieldLabel } from "./components/field";

/** The page a form belongs to: a refusal returns to it, and a result is shown on it when it is the result object's own page. */
export function ReturnField({ href }: { readonly href: string }) {
  return <input type="hidden" name="return" value={href} />;
}

/**
 * Native forms have no dialog, so they expose the consequence beside the required
 * acknowledgement. Enhanced forms confirm the same text in the dialog on submission;
 * the runtime hides server-rendered prompts and hydrated islands render none.
 */
export function ConfirmationFallback({ message, details }: { readonly message: string; readonly details?: string }) {
  const id = useId();
  const enhanced = useEnhanced();
  if (enhanced) return null;
  return <div className="confirmation-prompt" data-confirmation-prompt=""><Label className="confirmation-fallback" data-confirmation-fallback="" title={message}><input type="checkbox" required aria-label={message}/><span>确认</span></Label><InfoPopover id={`confirmation-${id}`} label="操作影响" iconOnly><p>{message}</p>{details ? <p data-confirmation-details="">{details}</p> : null}</InfoPopover></div>;
}

/**
 * A consequential confirmation in two parts: the primary sentence names the object and
 * its immediate effect; details say what does not change and how to recover. Forms
 * carry both as data-confirmation and data-confirmation-details for the dialog.
 */
export interface Confirmation { readonly primary: string; readonly details?: string }
export function confirmationAttributes(confirmation: Confirmation): { readonly "data-confirmation": string; readonly "data-confirmation-details"?: string } {
  return { "data-confirmation": confirmation.primary, "data-confirmation-details": confirmation.details };
}


export function KeyExpiryField() {
  return <><Field control={{label: "到期时间（UTC，可选）", name: "expires_at_utc", type: "datetime-local", min: "0001-01-01T00:00", max: "9999-12-31T23:59:59", step: "1"}} /><p className="caption">留空为 90 天；最长 365 天。新密钥使用这次选择的到期时间。</p></>;
}

const WIDTH_BY_TYPE: Partial<Record<NonNullable<FieldControl["type"]>, NonNullable<FieldControl["width"]>>> = {
  number: "number", date: "short", "datetime-local": "short", email: "short"
};

export function Field({ control }: { readonly control: FieldControl }) {
  const id = useId();
  const width = control.width ?? WIDTH_BY_TYPE[control.type ?? "text"] ?? "fill";
  return (
    <FieldPrimitive className="radix-field" data-width={width === "fill" ? undefined : width} data-invalid={Boolean(control.error) || undefined}>
      <FieldLabel htmlFor={id}>{control.label}</FieldLabel>
      <Input
        id={id}
        name={control.name}
        type={control.type ?? "text"}
        defaultValue={control.value}
        placeholder={control.placeholder}
        required={control.required}
        autoComplete={control.autoComplete}
        maxLength={control.maxLength}
        inputMode={control.inputMode}
        pattern={control.pattern}
        min={control.min}
        max={control.max}
        step={control.step}
        autoFocus={control.autoFocus || Boolean(control.error)}
        aria-invalid={control.error ? "true" : undefined}
        aria-describedby={[control.error ? `${id}-error` : null, control.describedBy].filter(Boolean).join(" ") || undefined}
      />
      {control.error ? <p className="form-error" id={`${id}-error`} role="alert" data-error-code={control.error.code}>{control.error.message}</p> : null}
    </FieldPrimitive>
  );
}


export function InventorySearchView({ control }: { readonly control: InventorySearchControl }) {
  return (
    <form
      className="inventory-search"
      method="get"
      action={control.action}
      data-dashboard-search="true"
      role="search"
      aria-label={control.label}
    >
      {control.hidden.map((field) => <input key={field.name} type="hidden" name={field.name} value={field.value} />)}
      <Label className="sr-only" htmlFor={control.id}>{control.label}</Label>
      <InputGroup><InputGroupAddon><Icon name="search" /></InputGroupAddon><InputGroupInput
        id={control.id}
        type="search"
        name={control.field}
        defaultValue={control.value}
        placeholder={control.label}
        aria-label={control.label}
        maxLength={256}
        autoComplete="off"
      /><InputGroupAddon align="inline-end"><InputGroupButton type="submit" variant="ghost" size="icon-sm" aria-label={control.label}><Icon name="arrow"/><span className="sr-only">搜索</span></InputGroupButton></InputGroupAddon></InputGroup>
      {control.clearHref === null ? null : <a className="action-link" data-dashboard-link="true" href={control.clearHref}>清除</a>}
    </form>
  );
}

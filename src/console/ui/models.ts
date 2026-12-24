
export interface FieldControl {
  readonly label: string;
  readonly name: string;
  readonly type?: "text" | "email" | "url" | "password" | "date" | "datetime-local" | "number";
  readonly value?: string;
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly autoComplete?: "off";
  readonly maxLength?: number;
  readonly inputMode?: "numeric";
  readonly pattern?: string;
  readonly min?: string;
  readonly max?: string;
  readonly step?: string;
  readonly autoFocus?: boolean;
  /** Why the submitted value was refused, shown at the field. */
  readonly error?: { readonly message: string; readonly code?: string } | null;
  readonly describedBy?: string;
  /** How wide the value is, not the column: a name or date is short, a count narrow; an address, path or secret fills its column. */
  readonly width?: "short" | "number" | "fill";
}


interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  /** Optional machine state of the chosen object, exposed as `data-option-state`. */
  readonly state?: string;
}

export interface SelectControl {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly required: boolean;
  readonly options: readonly SelectOption[];
  readonly value: string;
}

export interface CheckControl {
  readonly name: string;
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly checked: boolean;
}

export type CreditPolicyMode = "limited" | "unlimited" | "disabled";

export interface CreditPolicyControl {
  readonly id: string;
  readonly action: string;
  readonly clientLabel: string;
  readonly personId: string;
  readonly personLabel: string;
  readonly returnHref?: string;
  readonly mode: CreditPolicyMode;
  readonly monthlyAllowance: string;
  /** Saving makes an inherited policy personal. */
  readonly source: "personal" | "organization";
}

export interface AccessChoiceControl {
  readonly id: "codex" | "grok" | "xai";
  readonly accessLevel: "everyday" | "selected";
  readonly disabled?: boolean;
  readonly label: string;
  readonly badge: string | null;
  readonly description: string;
}

interface SearchField {
  readonly name: string;
  readonly value: string;
}

export interface InventorySearchControl {
  readonly id: string;
  readonly action: string;
  readonly label: string;
  readonly field: "q" | "key_q";
  readonly value: string;
  readonly hidden: readonly SearchField[];
  readonly clearHref: string | null;
}

export interface CopySecretControl {
  readonly token: string;
}

export interface DisclosureControl {
  readonly id: string;
  readonly title: string;
  readonly token: string;
}

export interface MemberKeyFormModel {
  readonly action: string;
  readonly returnHref: string;
  readonly submissionId?: string;
  readonly codexConnection?: SelectControl;
  /** `reason`: why a new key cannot include the service now. */
  readonly surfaces: readonly (CheckControl & { readonly reason: string | null })[];
  readonly expiry: SelectControl;
  /** Where cancelling goes; a first key has no list to go back to. */
  readonly cancelHref: string | null;
}

export function isCreditPolicyMode(value: unknown): value is CreditPolicyMode {
  return value === "limited" || value === "unlimited" || value === "disabled";
}


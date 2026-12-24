import type { ComponentProps, ReactNode } from "react";
import { Icon, type IconName } from "./icon";

export type Tone = "ok" | "bad" | "warn" | "no";
/** `bad`: broken or refused by the provider. `warn`: a limit reached or a date coming. */
export const EXCEPTION_GLYPH: Partial<Record<Tone, IconName>> = { bad: "close", warn: "attention" };

/** What holds now. An expected state is a plain muted word; only an exception takes colour, weight and an icon. */
export function StateWord({ tone, label, ...attributes }: { readonly tone: Tone; readonly label: ReactNode } & Omit<ComponentProps<"span">, "children" | "className">) {
  const glyph = EXCEPTION_GLYPH[tone];
  return <span {...attributes} className={glyph ? `state ${tone}` : "state"} data-tone={tone}>{glyph ? <Icon name={glyph} /> : null}{label}</span>;
}

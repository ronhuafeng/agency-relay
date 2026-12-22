import type { ComponentProps, ReactNode } from "react";
import { Icon, type IconName } from "./icon";

export type Tone = "ok" | "bad" | "warn" | "no";
/** One glyph per tone, on every page. */
export const TONE_GLYPH: Readonly<Record<Tone, IconName>> = { ok: "check", bad: "close", warn: "attention", no: "unavailable" };

/** A state word with its glyph; the word carries the meaning, the color only repeats it. */
export function StateWord({ tone, label, ...attributes }: { readonly tone: Tone; readonly label: ReactNode } & Omit<ComponentProps<"span">, "children" | "className">) {
  return <span {...attributes} className="state-word" data-tone={tone}><Icon name={TONE_GLYPH[tone]} />{label}</span>;
}

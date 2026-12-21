import { readFileSync } from "node:fs";
import { lint } from "@google/design.md/linter";
import { build, defineConfig, parse, type TokenNormalized, type TokenNormalizedSet } from "@terrazzo/parser";
import css from "@terrazzo/plugin-css";

function cssValue(token: TokenNormalized): string | undefined {
  if (token.$type === "color") {
    const hex = token.$value.hex;
    if (!hex || !/^#[0-9a-f]{6}$/.test(hex)) throw new Error(`Color ${token.id} did not resolve to a 6-digit sRGB hex.`);
    return hex;
  }
  if (token.$type === "shadow") {
    const shadow = Array.isArray(token.$value) ? token.$value[0] : token.$value;
    if (!shadow) throw new Error(`Shadow ${token.id} did not resolve.`);
    return `${shadow.offsetX.value}px ${shadow.offsetY.value}px 0 var(--color-pixel)`;
  }
  return undefined;
}

const config = defineConfig({
  plugins: [css({
    filename: "tokens.css",
    transform: cssValue,
    permutations: [
      {
        input: { theme: "light" },
        prepare: (contents) => `:root {\n  color-scheme: light dark;\n${contents}\n}\n`,
      },
      {
        input: { theme: "dark" },
        prepare: (contents) => `@media (prefers-color-scheme: dark) {\n  :root {\n${contents}\n  }\n}\n`,
      },
    ],
  })],
}, { cwd: new URL("../", import.meta.url) });

function hex(tokens: TokenNormalizedSet, id: string): string {
  const token = tokens[id];
  if (!token || token.$type !== "color" || !token.$value.hex) throw new Error(`Missing resolved color ${id}.`);
  return token.$value.hex;
}

function dimension(tokens: TokenNormalizedSet, id: string): string {
  const token = tokens[id];
  if (!token || token.$type !== "dimension") throw new Error(`Missing resolved dimension ${id}.`);
  return `${token.$value.value}${token.$value.unit}`;
}

function fontFamily(families: string | readonly string[]): string {
  const generic = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong"]);
  return (typeof families === "string" ? [families] : families).map((name) => generic.has(name) || /^[A-Za-z]+$/.test(name) ? name : `"${name}"`).join(", ");
}

function typography(tokens: TokenNormalizedSet, id: string): string {
  const token = tokens[id];
  if (!token || token.$type !== "typography") throw new Error(`Missing resolved typography ${id}.`);
  const value = token.$value;
  const size = value.fontSize;
  if (!size || typeof value.fontWeight !== "number" || typeof value.lineHeight !== "number") {
    throw new Error(`Typography ${id} is missing font size, weight or line height.`);
  }
  return [
    `    fontFamily: '${fontFamily(value.fontFamily)}'`,
    `    fontSize: ${size.value}${size.unit}`,
    `    fontWeight: ${value.fontWeight}`,
    `    lineHeight: ${value.lineHeight}`,
  ].join("\n");
}

function frontmatter(light: TokenNormalizedSet, dark: TokenNormalizedSet): string {
  const colors = ["primary", "primary-foreground", "background", "card", "foreground", "muted-foreground", "border", "input", "secondary", "accent", "ok", "warn", "destructive", "destructive-foreground"];
  const palette = [
    ...colors.map((name) => `  ${name}: "${hex(light, `color.${name}`)}"`),
    ...colors.map((name) => `  dark-${name}: "${hex(dark, `color.${name}`)}"`),
  ].join("\n");
  const target = dimension(light, "control.target");
  const content = dimension(light, "space.content");
  const menu = dimension(light, "control.menu");
  const divider = dimension(light, "control.divider");
  const button = (name: string, background: string, text: string) => [
    `  ${name}:`,
    `    backgroundColor: "${background}"`,
    `    textColor: "${text}"`,
    name.endsWith("-dark") ? "" : `    typography: "{typography.label}"`,
    `    rounded: "{rounded.control}"`,
    `    height: ${target}`,
  ].filter(Boolean).join("\n");
  return `---
version: alpha
name: Agency Relay Console
description: Cyan actions, a task rail for the organization and a task bar for personal spaces, cool white workspaces and deep indigo dark surfaces.
colors:
${palette}
typography:
  page-title:
${typography(light, "typography.page-title")}
  section-title:
${typography(light, "typography.section-title")}
  body:
${typography(light, "typography.body")}
  label:
${typography(light, "typography.label")}
  caption:
${typography(light, "typography.caption")}
  input-phone:
${typography(light, "typography.input-phone")}
  technical:
${typography(light, "typography.technical")}
rounded:
  none: ${dimension(light, "rounded.none")}
  control: ${dimension(light, "rounded.control")}
  container: ${dimension(light, "rounded.container")}
spacing:
  micro: ${dimension(light, "space.micro")}
  related: ${dimension(light, "space.related")}
  compact: ${dimension(light, "space.compact")}
  content: ${content}
  section: ${dimension(light, "space.section")}
  page: ${dimension(light, "space.page")}
  wide: ${dimension(light, "space.wide")}
components:
${button("button-primary", "{colors.primary}", "{colors.primary-foreground}")}
${button("button-secondary", "{colors.card}", "{colors.foreground}")}
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.destructive-foreground}"
    rounded: "{rounded.control}"
    height: ${target}
  task-card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.container}"
    padding: ${content}
  selected-row:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.foreground}"
  account-menu:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.container}"
    width: ${menu}
  caption:
    textColor: "{colors.muted-foreground}"
    typography: "{typography.caption}"
  divider:
    backgroundColor: "{colors.border}"
    height: ${divider}
  badge-success:
    textColor: "{colors.ok}"
  badge-warning:
    textColor: "{colors.warn}"
${button("button-primary-dark", "{colors.dark-primary}", "{colors.dark-primary-foreground}")}
${button("button-secondary-dark", "{colors.dark-card}", "{colors.dark-foreground}")}
${button("button-destructive-dark", "{colors.dark-destructive}", "{colors.dark-destructive-foreground}")}
  page-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-foreground}"
  badge-dark:
    backgroundColor: "{colors.dark-secondary}"
    textColor: "{colors.dark-muted-foreground}"
  badge-success-dark:
    textColor: "{colors.dark-ok}"
  badge-warning-dark:
    textColor: "{colors.dark-warn}"
  selected-row-dark:
    backgroundColor: "{colors.dark-accent}"
    textColor: "{colors.dark-foreground}"
  divider-dark:
    backgroundColor: "{colors.dark-border}"
    height: ${divider}
---
`;
}

function designBody(source: string): string {
  const close = source.indexOf("\n---\n", 4);
  if (!source.startsWith("---\n") || close < 0) throw new Error("design.md frontmatter is missing.");
  return source.slice(close + "\n---\n".length);
}

function lintDesignMd(contents: string): void {
  const report = lint(contents);
  if (report.summary.errors > 0) {
    const errors = report.findings.filter((finding) => finding.severity === "error").map((finding) => finding.message);
    throw new Error(`design.md lint reported errors:\n${errors.join("\n")}`);
  }
}

export interface DesignTokenProjection {
  readonly css: string;
  readonly designMd: string;
  readonly theme: {
    readonly light: { readonly background: string; readonly card: string };
    readonly dark: { readonly background: string; readonly card: string };
  };
}

export function projectDesignTokens(): Promise<Omit<DesignTokenProjection, "designMd">>;
export function projectDesignTokens(designMdSource: string, filename?: URL): Promise<DesignTokenProjection>;
export async function projectDesignTokens(designMdSource?: string, filename = new URL("../tokens/console.resolver.json", import.meta.url)): Promise<Omit<DesignTokenProjection, "designMd"> | DesignTokenProjection> {
  const parsed = await parse([{ filename, src: readFileSync(filename, "utf8") }], { config });
  if (!parsed.resolver) throw new Error("Console token resolver did not load.");
  const light = parsed.resolver.apply({ theme: "light" });
  const dark = parsed.resolver.apply({ theme: "dark" });
  const built = await build(light, { resolver: parsed.resolver, sources: parsed.sources, config });
  const file = built.outputFiles.find((entry) => String(entry.filename).endsWith("tokens.css"));
  if (!file) throw new Error("Terrazzo did not generate tokens.css.");
  const theme = {
    light: { background: hex(light, "color.background"), card: hex(light, "color.card") },
    dark: { background: hex(dark, "color.background"), card: hex(dark, "color.card") },
  };
  const runtime = { css: String(file.contents).replace(/^--/gm, "  --"), theme };
  if (designMdSource === undefined) return runtime;
  const designMd = `${frontmatter(light, dark)}${designBody(designMdSource)}`;
  lintDesignMd(designMd);
  return { ...runtime, designMd };
}

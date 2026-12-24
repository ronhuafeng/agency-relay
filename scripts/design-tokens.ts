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
    const offset = `${shadow.offsetX.value}px ${shadow.offsetY.value}px`;
    // A hard edge is the pixel accent; a blurred one is a soft lift in its own color.
    if (!shadow.blur.value) return `${offset} 0 var(--color-pixel)`;
    const { components, alpha } = shadow.color;
    return `${offset} ${shadow.blur.value}px rgb(${components.map(part => Math.round(Number(part) * 255)).join(" ")} / ${alpha ?? 1})`;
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

/** The dark scheme states only the tokens whose value differs; every other token cascades from :root. */
function darkDifferencesOnly(css: string): string {
  const [light, dark, ...rest] = css.split("@media (prefers-color-scheme: dark)");
  if (dark === undefined || rest.length > 0) throw new Error("tokens.css must have exactly one dark scheme.");
  const lightDeclarations = new Set(light!.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("--")));
  return `${light}@media (prefers-color-scheme: dark)${dark.split("\n").filter((line) => !lightDeclarations.has(line.trim())).join("\n")}`;
}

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

/**
 * The design.md frontmatter the resolver declares under `$extensions`: which resolved tokens it
 * shows and the component recipes. A recipe value is design.md text, or `{token}` for a resolved
 * dimension. Colors appear for the light theme, then for the dark theme with a `dark-` prefix.
 */
interface DesignMdProjection {
  readonly version: string;
  readonly name: string;
  readonly description: string;
  readonly colors: Readonly<Record<string, string>>;
  readonly typography: Readonly<Record<string, string>>;
  readonly rounded: Readonly<Record<string, string>>;
  readonly spacing: Readonly<Record<string, string>>;
  readonly components: Readonly<Record<string, Readonly<Record<string, string | { readonly token: string }>>>>;
}

function designMdProjection(resolver: URL): DesignMdProjection {
  const projection = JSON.parse(readFileSync(resolver, "utf8")).$extensions?.["dev.agency-relay.design-md"];
  if (!projection) throw new Error("The token resolver declares no design.md projection.");
  return projection;
}

function frontmatter(projection: DesignMdProjection, light: TokenNormalizedSet, dark: TokenNormalizedSet): string {
  const entries = <T>(map: Readonly<Record<string, T>>, line: (key: string, value: T) => string) => Object.entries(map).map(([key, value]) => line(key, value));
  const components = Object.entries(projection.components).flatMap(([name, recipe]) => [`  ${name}:`,
    ...entries(recipe, (key, value) => `    ${key}: ${typeof value === "string" ? `"${value}"` : dimension(light, value.token)}`)]);
  return [
    "---",
    `version: ${projection.version}`,
    `name: ${projection.name}`,
    `description: ${projection.description}`,
    "colors:",
    ...entries(projection.colors, (name, id) => `  ${name}: "${hex(light, id)}"`),
    ...entries(projection.colors, (name, id) => `  dark-${name}: "${hex(dark, id)}"`),
    "typography:",
    ...entries(projection.typography, (name, id) => `  ${name}:\n${typography(light, id)}`),
    "rounded:",
    ...entries(projection.rounded, (name, id) => `  ${name}: ${dimension(light, id)}`),
    "spacing:",
    ...entries(projection.spacing, (name, id) => `  ${name}: ${dimension(light, id)}`),
    "components:",
    ...components,
    "---",
    ""
  ].join("\n");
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
  const runtime = { css: darkDifferencesOnly(String(file.contents).replace(/^--/gm, "  --")), theme };
  if (designMdSource === undefined) return runtime;
  const designMd = `${frontmatter(designMdProjection(filename), light, dark)}${designBody(designMdSource)}`;
  lintDesignMd(designMd);
  return { ...runtime, designMd };
}

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { projectDesignTokens } from "../../scripts/design-tokens";

describe("DTCG console projection", () => {
  it("builds runtime tokens without a document input or document projection", async () => {
    const runtime = await projectDesignTokens();
    expect(runtime.css).toContain("--color-background:");
    expect(runtime).not.toHaveProperty("designMd");
  });
  it("projects the shared palette into the runtime theme and design.md", async () => {
    const source = readFileSync("design.md", "utf8");
    const projected = await projectDesignTokens(source);
    for (const theme of [projected.theme.light, projected.theme.dark]) {
      expect(theme.background).toMatch(/^#[0-9a-f]{6}$/);
      expect(theme.card).toMatch(/^#[0-9a-f]{6}$/);
      expect(projected.css).toContain(`--color-background: ${theme.background};`);
      expect(projected.css).toContain(`--color-card: ${theme.card};`);
      expect(projected.designMd).toContain(`"${theme.background}"`);
      expect(projected.designMd).toContain(`"${theme.card}"`);
    }
    expect(projected.theme.light.background).not.toBe(projected.theme.dark.background);
    expect(projected.css).not.toContain("var(color-pixel)");
    const defined = new Set([...projected.css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
    const references = [...projected.css.matchAll(/var\(([^,)]+)/g)].map(match => match[1]);
    expect(references.every(name => defined.has(name))).toBe(true);
    // Every custom property is its DTCG id with "." replaced by "-"; composite
    // typography tokens add one property per sub-value.
    const ids = (node: object, path: readonly string[] = []): string[] => Object.entries(node).flatMap(([key, value]) =>
      key.startsWith("$") ? [] : "$value" in value ? [[...path, key].join(".")] : ids(value, [...path, key]));
    const expected = ["shared", "light"].flatMap(set => ids(JSON.parse(readFileSync(`tokens/${set}.tokens.json`, "utf8")))).map(id => `--${id.replaceAll(".", "-")}`);
    expect(expected).toEqual(expect.arrayContaining(["--color-background", "--space-micro", "--rounded-control", "--font-sans", "--shadow-pixel"]));
    for (const name of expected) expect(defined.has(name)).toBe(true);
    for (const name of defined) expect(expected.some(id => name === id || (id.startsWith("--typography-") && name.startsWith(`${id}-`)))).toBe(true);
    expect(projected.css).toContain("--typography-body-font-family: var(--font-sans);");
    expect(projected.css).toContain("--typography-technical-font-family: var(--font-mono);");
    expect(projected.designMd).toBe(source);
  });
  it("projects an edited canonical typography into both native CSS and design.md", async () => {
    const directory = mkdtempSync(join(tmpdir(), "relay-typography-"));
    try {
      cpSync("tokens", directory, {recursive: true});
      const path = join(directory, "shared.tokens.json");
      const shared = JSON.parse(readFileSync(path, "utf8"));
      shared.typography.body.$value.fontSize.value = 18;
      shared.typography.body.$value.fontWeight = 425;
      shared.typography.body.$value.lineHeight = 1.7;
      shared.typography.body.$value.letterSpacing.value = 0.2;
      shared.typography.body.$value.fontFamily = "{font.mono}";
      shared.font.sans.$value = ["Fixture Sans", "sans-serif"];
      shared.font.mono.$value = ["Fixture Mono", "monospace"];
      writeFileSync(path, JSON.stringify(shared));
      const projected = await projectDesignTokens(readFileSync("design.md", "utf8"), pathToFileURL(join(directory, "console.resolver.json")));
      expect(projected.css).toContain("--typography-body-font-size: 18px;");
      expect(projected.css).toContain("--typography-body-font-weight: 425;");
      expect(projected.css).toContain("--typography-body-line-height: 1.7;");
      expect(projected.css).toContain("--typography-body-letter-spacing: 0.2px;");
      expect(projected.css).toContain('--font-sans: "Fixture Sans", sans-serif;');
      expect(projected.css).toContain('--font-mono: "Fixture Mono", monospace;');
      expect(projected.css).toContain("--typography-body-font-family: var(--font-mono);");
      expect(projected.css).toContain("--typography-body: var(--typography-body-font-weight) var(--typography-body-font-size)/var(--typography-body-line-height) var(--typography-body-font-family);");
      expect(projected.designMd).toContain("  body:\n    fontFamily: '\"Fixture Mono\", monospace'\n    fontSize: 18px\n    fontWeight: 425\n    lineHeight: 1.7");
    } finally {
      rmSync(directory, {recursive: true, force: true});
    }
  });
});

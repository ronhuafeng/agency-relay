import stylelint from "stylelint";

const ruleName = "relay/token-policy";
const messages = stylelint.utils.ruleMessages(ruleName, {
  redeclared: (property) => `Do not redeclare generated token ${property}.`,
  literal: (property) => `Use tokens for fixed values in ${property}.`,
  unknown: (name) => `Unknown token reference ${name}.`,
  laundered: (property) => `Custom property ${property} cannot hide a raw color, shape, or elevation value.`,
  unproven: (property) => `Custom property ${property} must reference a generated token.`,
  structural: (name) => `Structural custom property ${name} cannot supply a visual value.`,
});

const meta = { url: "https://github.com/ronhuafeng/agency-relay/blob/main/docs/develop/design-system.md" };
const visualProperty = /^(?:color|background(?:-color)?|border(?:-color|-radius)?|box-shadow|outline(?:-color)?|fill|stroke|caret-color|text-decoration-color)$/;

export function aliasTarget(value) {
  return value.match(/^\s*var\(\s*(--[a-z0-9-]+)\s*\)\s*$/i)?.[1] ?? null;
}

export function directThemeAliases(declarations, generated) {
  const structural = new Set();
  const targets = new Map();
  for (const [property, value] of declarations) {
    if (generated.has(property)) continue;
    const target = aliasTarget(value);
    if (target) {
      const known = targets.get(property) ?? [];
      known.push(target);
      targets.set(property, known);
    } else if (classifyCustomProperty(value) === "structural") structural.add(property);
  }
  const aliases = [];
  for (const [property, known] of targets) {
    if (!structural.has(property) && known.every((target) => generated.has(target))) aliases.push(property);
  }
  return { aliases, structural: [...structural] };
}

export function classifyCustomProperty(value) {
  if (aliasTarget(value)) return "alias";
  const lengths = value.match(/-?\d*\.?\d+(?:px|rem|em|%|vh|vw|dvh|dvw)/gi) ?? [];
  let stripped = value;
  let previous;
  do {
    previous = stripped;
    stripped = stripped.replace(/\bvar\(\s*--[a-z0-9-]+\s*\)/gi, " ");
    stripped = stripped.replace(/\b(?:calc|env)\([^()]*\)/gi, " ");
  } while (stripped !== previous);
  const residue = stripped
    .replace(/-?\d*\.?\d+(?:px|rem|em|%|vh|vw|dvh|dvw|ms|s)\b/gi, " ")
    .replace(/[%.,+\-*/()\s\d]/g, "");
  const hasRawColor = /#[0-9a-f]{3,8}\b/i.test(value) || /[a-z]/i.test(residue);
  if (hasRawColor || (lengths.length > 1 && !/^\s*calc\(/i.test(value))) return "visual";
  return "structural";
}

// A generated token whose name is a Tailwind theme key is registered as itself in a
// non-emitting theme block, so utilities read the token without redefining it.
function registersTailwindKey(decl) {
  const parent = decl.parent;
  return parent?.type === "atrule" && parent.name === "theme" && /\breference\b/.test(parent.params)
    && /\binline\b/.test(parent.params) && aliasTarget(decl.value) === decl.prop;
}

const spacing = /^(?:(?:column-|row-)?gap|(?:padding|margin)(?:-[a-z]+)*)$/;
const typography = /^(?:font(?:-size|-weight|-family)?|line-height)$/;
const motion = /^(?:transition|animation)(?:-duration|-delay|-timing-function)?$/;

function hasFixedValue({prop, value}) {
  // Fluid typography, proportional spacing and zero resets remain layout decisions.
  const raw = value.replace(/var\(\s*--[\w-]+\s*\)/g, " ");
  if (spacing.test(prop)) return /[\d.](?:px|rem|pt|em)\b/i.test(raw);
  if (typography.test(prop)) {
    if (/^(?:inherit|initial|unset|normal|0)$/.test(raw.trim())) return false;
    if (prop === "font-family") return raw.trim() !== "";
    return /[\d.](?:px|rem|pt|em)\b|(?:^|[\s/])(?:\d*\.?\d+|bold(?:er)?|lighter)(?=$|[\s,)])/i.test(raw);
  }
  return motion.test(prop) && /\d(?:ms|s)\b|\b(?:linear|ease(?:-in-out|-in|-out)?|cubic-bezier)\b/i.test(raw);
}

function rule(primary) {
  return (root, result) => {
    const valid = stylelint.utils.validateOptions(result, ruleName, {
      actual: primary,
      possible: { tokens: [String], aliases: [String], structural: [String], runtime: [String] },
    });
    if (!valid) return;
    const generated = new Set(primary.tokens);
    const aliases = new Set(primary.aliases ?? []);
    const structural = new Set(primary.structural ?? []);
    const runtime = new Set(primary.runtime ?? []);
    const aliasDeclarations = [];
    root.walkDecls((decl) => {
      if (!decl.prop.startsWith("--") || generated.has(decl.prop)) {
        if (decl.prop.startsWith("--") && generated.has(decl.prop) && !registersTailwindKey(decl)) {
          stylelint.utils.report({ ruleName, result, node: decl, message: messages.redeclared(decl.prop) });
        }
        return;
      }
      const kind = classifyCustomProperty(decl.value);
      if (kind === "visual") {
        stylelint.utils.report({ ruleName, result, node: decl, message: messages.laundered(decl.prop) });
      } else if (kind === "structural") structural.add(decl.prop);
      else aliasDeclarations.push(decl);
    });
    for (const decl of aliasDeclarations) {
      if (structural.has(decl.prop)) continue;
      const target = aliasTarget(decl.value);
      if (target && generated.has(target)) aliases.add(decl.prop);
      else stylelint.utils.report({ ruleName, result, node: decl, message: messages.unproven(decl.prop) });
    }
    root.walkDecls((decl) => {
      if (decl.prop.startsWith("--")) return;
      if (hasFixedValue(decl)) {
        stylelint.utils.report({ ruleName, result, node: decl, message: messages.literal(decl.prop) });
      }
      for (const match of decl.value.matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g)) {
        const name = match[1];
        if (generated.has(name) || aliases.has(name) || runtime.has(name) || name.startsWith("--radix-")) continue;
        if (structural.has(name)) {
          if (visualProperty.test(decl.prop) || typography.test(decl.prop) || spacing.test(decl.prop)) {
            stylelint.utils.report({ ruleName, result, node: decl, message: messages.structural(name) });
          }
          continue;
        }
        stylelint.utils.report({ ruleName, result, node: decl, message: messages.unknown(name) });
      }
    });
  };
}

rule.ruleName = ruleName;
rule.messages = messages;
rule.meta = meta;

export default stylelint.createPlugin(ruleName, rule);

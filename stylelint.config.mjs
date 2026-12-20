import { readFileSync } from "node:fs";
import tokenPolicy, { directThemeAliases } from "./scripts/stylelint-token-policy.mjs";

function declarations(path) {
  return [...readFileSync(path, "utf8").matchAll(/(?:^|[^\w-])(--[a-z0-9-]+)\s*:\s*([^;}{]+)/g)]
    .map((match) => [match[1], match[2].trim()]);
}

const tokens = [...new Set(declarations("src/console/generated/tokens.css").map(([property]) => property))];
const authored = [
  ...declarations("src/console/console.css"),
  ...declarations("src/console/console-layout.css"),
  ...declarations("src/console/ui/components/primitives.css"),
].filter(([property]) => !tokens.includes(property));
const authoredProperties = directThemeAliases(authored, new Set(tokens));
const aliases = authoredProperties.aliases;
const structural = authoredProperties.structural;

export default {
  ignoreDisables: true,
  plugins: [tokenPolicy],
  // Generated tokens are owned by console:check. This config lints authored styles.
  ignoreFiles: ["src/console/generated/**"],
  rules: {
    "color-no-hex": true,
    // Pages style through classes and data hooks; ID selectors out-specify primitives.
    "selector-max-id": 0,
    "relay/token-policy": {
      tokens,
      aliases,
      structural,
      runtime: ["--dashboard-scroll-inset", "--sidebar-width", "--sidebar-width-icon"],
    },
  },
};

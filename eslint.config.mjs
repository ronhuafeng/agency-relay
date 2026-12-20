import babelParser from "@babel/eslint-parser";
import eslintPluginTailwindcss from "eslint-plugin-tailwindcss";
import visualStyle from "./scripts/eslint-visual-style.mjs";

const parserOptions = {
  requireConfigFile: false,
  babelOptions: {
    presets: ["@babel/preset-typescript", ["@babel/preset-react", { runtime: "automatic" }]],
  },
};

const tailwindSettings = {
  tailwindcss: {
    cssConfigPath: "src/console/console.css",
    callees: ["cn", "cva"],
  },
};

export default [
  {
    files: ["src/console/**/*.tsx"],
    linterOptions: { noInlineConfig: true },
    languageOptions: { parser: babelParser, parserOptions },
    plugins: { tailwindcss: eslintPluginTailwindcss, relay: visualStyle },
    settings: tailwindSettings,
    rules: {
      "tailwindcss/no-arbitrary-value": "error",
      "relay/visual-style": "error",
    },
  },
  {
    files: ["src/console/ui/components/**/*.{ts,tsx}"],
    languageOptions: { parser: babelParser, parserOptions },
    rules: {
      "no-restricted-imports": ["error", { patterns: [{
        regex: "(?:^|/)(?:pages|client)(?:/|$)|(?:^|/)dashboard-document$",
        message: "Pass data and actions into primitives from the owning composition.",
      }] }],
    },
  },
];

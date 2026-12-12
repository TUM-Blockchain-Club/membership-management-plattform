import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Motion system (app/globals.css): transition-all also animates layout
    // properties such as width and padding. Use `transition`,
    // `transition-colors` or `transition-transform` instead.
    files: ["**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/\\btransition-all\\b/]",
          message: "Avoid transition-all: use transition, transition-colors or transition-transform.",
        },
        {
          selector: "TemplateElement[value.raw=/\\btransition-all\\b/]",
          message: "Avoid transition-all: use transition, transition-colors or transition-transform.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Agent worktrees and local Supabase stand-in data live inside the checkout.
    ".claude/**",
    ".local-stack/**",
  ]),
]);

export default eslintConfig;

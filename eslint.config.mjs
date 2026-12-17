import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";
import checkFile from "eslint-plugin-check-file";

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
  {
    // Naming convention (AGENTS.md): folders kebab-case (route groups, dynamic segments and
    // _private folders allowed), React component files PascalCase.tsx, hooks useThing.ts(x),
    // other modules camelCase.ts. shadcn's components/ui keeps its kebab-case names.
    files: ["{app,components,hooks,lib}/**/*.{ts,tsx}", "proxy.ts"],
    ignores: ["components/ui/**"],
    plugins: { "check-file": checkFile },
    rules: {
      "check-file/folder-naming-convention": ["error", { "{app,components,hooks,lib}/**/": "NEXT_JS_APP_ROUTER_CASE" }],
      "check-file/filename-naming-convention": [
        "error",
        {
          "**/*.tsx": "@(+([A-Z])*([a-zA-Z0-9])|use+([A-Z])*([a-zA-Z0-9]))",
          "**/*.ts": "CAMEL_CASE",
        },
        { ignoreMiddleExtensions: true },
      ],
    },
  },
  {
    // Next.js special files keep their framework names.
    files: ["app/**/{page,layout,loading,error,not-found,route,template,default,global-error}.{ts,tsx}"],
    rules: { "check-file/filename-naming-convention": "off" },
  },
  {
    // CommonJS files (test preload hooks) can only load modules with require().
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  // Turn off stylistic rules that Prettier owns. Keep this after every other config.
  prettier,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

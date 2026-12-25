import { resolve } from "node:path";
import { defineConfig } from "oxlint";
import rootConfig from "../../oxlint.config.ts";
import {
  at,
  computedImport,
  pageExports,
  restrictedImports,
  syntax,
  testExports,
} from "../../tools/lint/oxlint-shared.ts";

// Oxlint requires absolute paths (not relative specifiers) for JS plugins inside `extends`.
const rootDir = resolve(import.meta.dirname, "../..");
const baseConfig = {
  ...rootConfig,
  jsPlugins: (rootConfig.jsPlugins ?? []).map((plugin) =>
    typeof plugin === "string" && plugin.startsWith(".") ? resolve(rootDir, plugin) : plugin,
  ),
};

export default defineConfig({
  extends: [baseConfig],
  jsPlugins: ["@shadcn/lint", "./scripts/ds-rules.ts"],
  settings: {
    shadcn: {
      note: "Tailwind's own colors, text sizes, corners and shadows are removed here. Use the names in apps/web/DESIGN.md, and add new ones there. The component's .meta.ts says what to use instead.",
    },
  },
  rules: {
    ...at("error", "local/no-bare-pipe local/scryfall-image-links local/public-env"),
    "local/restricted-syntax": syntax(computedImport),
    "no-restricted-imports": restrictedImports({
      paths: [
        {
          name: "cn",
          message:
            "Import cn from apps/web/lib/utils.ts. The package doesn't know our token names and drops text-title.",
        },
      ],
      patterns: [
        {
          group: [
            "@localcardboard/api",
            "@localcardboard/api/**",
            "**/../api/**",
            "**/apps/api/**",
            "**/docs/api/**",
          ],
          message: "Use @localcardboard/contracts for player API types.",
        },
        {
          group: ["drizzle-orm", "pg", "pg-copy-streams", "postgres"].flatMap((name) => [
            name,
            `${name}/**`,
          ]),
          message: "Keep database access in apps/api.",
        },
      ],
    }),
    // The design system's rules (apps/web/DESIGN.md).
    "shadcn/no-restyle": ["error", { allow: ["layout"] }],
    "shadcn/no-raw-colors": ["error", { allow: [], deny: ["*-white", "*-black"] }],
    ...at("error", "shadcn/no-arbitrary-values shadcn/no-unknown-classes shadcn/no-inline-styles"),
  },
  overrides: [
    {
      // Tests and scripts can name colors and classes.
      files: ["{app,components}/**"],
      rules: at("error", "design/use-component design/limits design/tokens"),
    },
    {
      // Components style themselves.
      files: ["components/ui/**"],
      rules: {
        "shadcn/no-restyle": "off",
        "shadcn/no-arbitrary-values": "off",
        "design/use-component": "off",
      },
    },
    {
      // Shows raw colors, which have no classes.
      files: ["app/kitchen-sink/color.tsx"],
      rules: { "shadcn/no-inline-styles": "off" },
    },
    {
      files: ["app/**/{page,layout,template,default}.tsx"],
      rules: { "local/restricted-syntax": syntax(computedImport, ...pageExports) },
    },
    {
      files: ["test/**/*.test.{ts,tsx}"],
      rules: { "local/restricted-syntax": syntax(computedImport, testExports) },
    },
    {
      files: ["test/**"],
      rules: { "local/exit-code-only": "error" },
    },
  ],
});

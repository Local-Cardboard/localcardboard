import { defineConfig } from "oxlint";
export default defineConfig({
  ignorePatterns: [".next/**", ".turbo/**", "next-env.d.ts"],
  plugins: ["react", "typescript", "import"],
  categories: { correctness: "error" },
  rules: { "typescript/no-explicit-any": "error" },
});

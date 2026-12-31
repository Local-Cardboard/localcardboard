import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { temporaryFolder } from "./temporary-folder";
import { anyTestFileNeedsDatabase } from "./test-db-usage";

const apiRoot = resolve(import.meta.dirname, "..");

function makeTree(files: Record<string, string>): string {
  const root = temporaryFolder("lcb-db-usage-");
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

describe("anyTestFileNeedsDatabase", () => {
  it("returns false for pure unit tests and ignores type-only imports and comments", () => {
    const root = makeTree({
      "src/lib/math.ts": `// Mentions DATABASE_URL and openTestDatabase only in a comment.\nexport const add = (a: number, b: number) => a + b;\n`,
      "test/db.ts": `export function openTestDatabase() {}\n`,
      "test/pure.test.ts": `import type { Db } from "@/db/query";\nimport { add } from "@/lib/math";\nexport const sum = add(1, 2);\nexport type Ref = Db;\n`,
    });
    expect(anyTestFileNeedsDatabase([join(root, "test/pure.test.ts")], root)).toBe(false);
  });

  it("detects direct and transitive DB imports, DB packages, identifiers, and dynamic imports", () => {
    const root = makeTree({
      "src/db/index.ts": `export const db = {};\n`,
      "src/lib/helper.ts": `import { db } from "@/db/index";\nexport const x = db;\n`,
      "src/lib/pg-helper.ts": `import postgres from "postgres";\nexport const p = postgres;\n`,
      "src/lib/env-helper.ts": `export const u = process.env.DATABASE_URL;\n`,
      "test/db.ts": `export function openTestDatabase() {}\n`,
      "test/direct-db.test.ts": `import { openTestDatabase } from "./db";\nvoid openTestDatabase;\n`,
      "test/transitive-db.test.ts": `import { x } from "@/lib/helper";\nvoid x;\n`,
      "test/pg-pkg.test.ts": `import { p } from "@/lib/pg-helper";\nvoid p;\n`,
      "test/env-ident.test.ts": `import { u } from "@/lib/env-helper";\nvoid u;\n`,
      "test/dynamic.test.ts": `export const load = (name: string) => import(name);\n`,
      "test/missing-import.test.ts": `import { x } from "./does-not-exist";\nvoid x;\n`,
    });
    for (const name of [
      "direct-db.test.ts",
      "transitive-db.test.ts",
      "pg-pkg.test.ts",
      "env-ident.test.ts",
      "dynamic.test.ts",
      "missing-import.test.ts",
    ]) {
      expect(anyTestFileNeedsDatabase([join(root, "test", name)], root), name).toBe(true);
    }
    expect(anyTestFileNeedsDatabase([], root)).toBe(true);
    expect(anyTestFileNeedsDatabase([join(root, "test/nonexistent.test.ts")], root)).toBe(true);
  });

  it("classifies real repository unit tests as DB-free and DB tests as needing a database", () => {
    expect(
      anyTestFileNeedsDatabase(
        [
          join(apiRoot, "test/display-options.test.ts"),
          join(apiRoot, "test/search-reader.test.ts"),
          join(apiRoot, "test/cargo-searchd.test.ts"),
        ],
        apiRoot,
      ),
    ).toBe(false);
    expect(
      anyTestFileNeedsDatabase(
        [join(apiRoot, "test/display-options.test.ts"), join(apiRoot, "test/card-names.test.ts")],
        apiRoot,
      ),
    ).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { lintAs } from "./lint";

// Name a piece before putting it in a query or template literal: lint refuses a call
// nested in a call inside a sql`…` template, and a list built and joined in place inside
// any template literal, in every kind of file the repository has.

const NESTED = expect.stringContaining("Name a piece before putting it inside a query");
const JOINED = expect.stringContaining("Name the list before joining it inside a template literal");

const paths = [
  "src/db/prices.ts",
  "src/db/staging.ts",
  "src/lib/search/query.ts",
  "src/imports/prices.ts",
  "src/tools/stock-reads.ts",
  "src/components/search-box.tsx",
  "src/app/page.tsx",
  "src/app/api/search/route.ts",
  "test/stock.test.ts",
  "test/db.ts",
  "vitest.config.ts",
];

const nestedInSql = [
  "const ids = [1, 2];",
  "console.log(sql`SELECT name FROM card WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);",
].join("\n");
const joinedInPlace = [
  'const columns = ["name", "set"];',
  'console.log(`SELECT ${[columns[0], columns[1]].join(", ")} FROM card`);',
  'console.log(`SELECT ${columns.map((column) => column.trim()).join(", ")} FROM card`);',
].join("\n");
const named = [
  'const columns = ["name", "set"];',
  "const point = { x: 1, y: 2 };",
  'console.log(`SELECT ${columns.join(", ")} FROM card`);',
  "console.log(sql`SELECT name FROM shop WHERE ${pointSql(point)}`);",
].join("\n");

const cases = paths.flatMap((path) =>
  [nestedInSql, joinedInPlace, named].map((code) => ({ path, code })),
);
const results = await lintAs(cases);

// What linting the text as that file's says, one finding a line.
function errors(path: string, code: string): string[] {
  const n = cases.findIndex((one) => one.path === path && one.code === code);
  return results[n]!.map((finding) => finding.text);
}

describe("naming a piece before putting it in a query", () => {
  it.each(paths)("refuses a call nested inside a sql template in %s", (path) => {
    expect(errors(path, nestedInSql)).toEqual([NESTED]);
  });

  it.each(paths)("refuses a list built and joined in a template literal in %s", (path) => {
    expect(errors(path, joinedInPlace)).toEqual([JOINED, JOINED]);
  });

  it.each(paths)("allows a named list and one call to a named helper in %s", (path) => {
    expect(errors(path, named)).toEqual([]);
  });
});

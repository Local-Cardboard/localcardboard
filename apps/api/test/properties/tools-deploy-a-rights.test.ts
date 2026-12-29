import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import fc from "fast-check";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recordShopClick } from "@/db/clicks";
import * as schema from "@/db/schema";
import { loadShops } from "@/db/shops";
import {
  resetSubmissionSweep,
  submissionAttempt,
  sweepSubmissions,
  type SubmissionAttempt,
} from "@/lib/deck/submission-claims";
import { openTestDatabase, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import { readRoot } from "./tools-deploy-a-selector";

// A rehearsal's site connects as a role that owns nothing. Two lists give it rights: the
// seed script's for the source copy, and the restore script's for the restored one.

const LISTS = {
  "a restored copy": "deploy/check/recover.sh",
  "the source copy": "deploy/check/verify-restore.sh",
};
const grantsIn = (path: string) => [
  ...readRoot(path).matchAll(/^GRANT (.+) ON (.+) TO rehearsal;$/gm),
];

/** The rights a list gives on each table by name, such as "INSERT shop_click". */
const rightsIn = (path: string) =>
  new Set(
    grantsIn(path).flatMap(([, rights, tables]) =>
      tables!.split(", ").flatMap((table) =>
        // A right on some columns is still a right. The laws below run with exactly those.
        rights!
          .replace(/\([^)]*\)/g, "")
          .split(", ")
          .map((right) => `${right} ${table}`),
      ),
    ),
  );

const TABLES = new Map(
  Object.entries(schema).flatMap(([name, table]) =>
    is(table, PgTable) ? [[name, getTableName(table)] as const] : [],
  ),
);

const WRITES: [RegExp, string][] = [
  [/INSERT INTO \$\{(\w+)\}|\.insert\((\w+)\)/g, "INSERT"],
  [/INSERT INTO \$\{(\w+)\}[^`]*DO UPDATE|\bUPDATE \$\{(\w+)\}|\.update\((\w+)\)/g, "UPDATE"],
  [/DELETE FROM \$\{(\w+)\}|\.delete\((\w+)\)/g, "DELETE"],
];

interface Module {
  imports: Map<string, { path: string; name: string }>;
  // The text of each top-level name, and of the statements that run on import, as "".
  parts: Map<string, { text: string; uses: Set<string> }>;
}

/** Every write to a table in the code that these modules can reach, name by name. */
function writesReachedFrom(entries: string[]): Set<string> {
  using parser = new API();
  const modules = new Map<string, Module>();
  function read(path: string): Module {
    const known = modules.get(path);
    if (known) return known;
    const module: Module = { imports: new Map(), parts: new Map() };
    modules.set(path, module);
    const text = readFileSync(path, "utf8");
    using parsed = parser.createSourceFile(path, text);
    const fileOf = (from: string) => {
      const base = from.startsWith("@/")
        ? resolve("src", from.slice(2))
        : resolve(dirname(path), from);
      return [base, `${base}.ts`, join(base, "index.ts")].find(
        (file) => file.endsWith(".ts") && existsSync(file),
      );
    };
    const usesOf = (part: ts.Node) => {
      const uses = new Set<string>();
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node)) uses.add(node.text);
        node.forEachChild(visit);
      };
      visit(part);
      return uses;
    };
    const add = (name: string, part: ts.Node) => {
      const before = module.parts.get(name);
      const uses = new Set([...(before?.uses ?? []), ...usesOf(part)]);
      const own = `${before?.text ?? ""}\n${text.slice(part.pos, part.end)}`;
      module.parts.set(name, { text: own, uses });
    };
    parsed.sourceFile.forEachChild((statement) => {
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
        const from = /["']([^"']+)["'];?\s*$/.exec(text.slice(statement.pos, statement.end))?.[1];
        const file = from && fileOf(from);
        if (!file) return;
        const named = /\{([^}]*)\}/.exec(text.slice(statement.pos, statement.end))?.[1] ?? "";
        for (const each of named.split(",")) {
          const [name, alias] = each
            .trim()
            .replace(/^type /, "")
            .split(" as ");
          if (name) module.imports.set(alias ?? name, { path: file, name });
        }
        const all = /\* as (\w+)/.exec(text.slice(statement.pos, statement.end))?.[1];
        if (all) module.imports.set(all, { path: file, name: "*" });
      } else if (ts.isVariableStatement(statement)) {
        for (const each of statement.declarationList.declarations)
          for (const name of usesOf(each.name)) add(name, each);
      } else {
        const named = (statement as { name?: ts.Node }).name;
        add(named && ts.isIdentifier(named) ? named.text : "", statement);
      }
    });
    return module;
  }

  const writes = new Set<string>();
  const seen = new Set<string>();
  function reach(path: string, name: string) {
    if (seen.has(`${path} ${name}`)) return;
    seen.add(`${path} ${name}`);
    const module = read(path);
    if (name === "*") for (const each of module.parts.keys()) reach(path, each);
    const imported = module.imports.get(name);
    if (imported) {
      reach(imported.path, "");
      reach(imported.path, imported.name);
    }
    const part = module.parts.get(name);
    if (!part) return;
    for (const [pattern, right] of WRITES) {
      for (const [, ...found] of part.text.matchAll(pattern)) {
        const table = TABLES.get(found.find(Boolean)!);
        if (table) writes.add(`${right} ${table}`);
      }
    }
    for (const use of part.uses) reach(path, use);
  }
  for (const entry of entries) reach(resolve(entry), "*");
  return writes;
}

describe("the rights of a rehearsal's site", () => {
  it("hold every write that the API and the search publisher make (#1167)", () => {
    const api = writesReachedFrom(globSync("src/app/api/**/route.ts"));
    const publisher = writesReachedFrom(["src/db/publish-search.ts"]);
    // Without these the walk is blind, and so is this law.
    expect([...api]).toEqual(
      expect.arrayContaining([
        "INSERT shop_click",
        "DELETE deck_submission",
        "UPDATE moxfield_pace",
      ]),
    );
    expect([...publisher]).toEqual(
      expect.arrayContaining(["INSERT search_publication", "UPDATE search_publication"]),
    );
    // A rehearsal has no MOXFIELD_USER_AGENT, so its site never calls Moxfield or paces a call.
    const needed = [...new Set([...api, ...publisher])].filter(
      (write) => !write.endsWith(" moxfield_pace"),
    );
    for (const path of Object.values(LISTS)) {
      const rights = rightsIn(path);
      expect(
        needed.filter((write) => !rights.has(write)),
        path,
      ).toEqual([]);
    }
  });
});

describe("a rehearsal's site", { timeout: 60_000 }, () => {
  // Roles belong to the whole server, so the role is one that is there already.
  const ROLE = sql.raw("pg_database_owner");
  const SHOP = "rehearsal-1";

  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await loadShops(database.db, [testShop(SHOP)]);
  });
  afterAll(async () => {
    await resetShops(database);
    await database.rows(sql`TRUNCATE deck_submission`);
    await database.rows(sql`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ROLE}`);
    await database.close();
  });

  // What a player's requests do to the database: visit a shop, check a deck under an ID, find
  // out what became of that check, and start nothing after all. "age" is a day going by.
  const step = fc.record({
    do: fc.constantFrom("visit", "claim", "claim", "recover", "release", "age", "sweep"),
    id: fc.nat(2),
  });
  type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

  async function answers(steps: Step[], asRole: boolean): Promise<unknown[]> {
    await database.rows(sql`TRUNCATE deck_submission, shop_click`);
    return database.db.withSession(async (db) => {
      const attempts = new Map<number, SubmissionAttempt>();
      const said: unknown[] = [];
      if (asRole) await db.execute(sql`SET ROLE ${ROLE}`);
      try {
        for (const { do: act, id } of steps) {
          const uuid = syntheticId(id);
          if (act === "visit") {
            said.push(await recordShopClick(db, { slug: id ? SHOP : "unlisted", page: "search" }));
          } else if (act === "claim" || act === "recover") {
            const attempt = submissionAttempt(() => db, uuid, { recovery: act === "recover" });
            attempts.set(id, attempt);
            said.push(await attempt.claim());
          } else if (act === "release") {
            await attempts.get(id)?.release();
          } else if (act === "sweep") {
            said.push(await sweepSubmissions(() => db));
          } else {
            await database.rows(sql`UPDATE deck_submission
              SET claimed_at = now() - interval '25 hours' WHERE id = ${uuid}::uuid`);
          }
        }
      } finally {
        await db.execute(sql`RESET ROLE`);
      }
      return said;
    });
  }

  it.each(Object.entries(LISTS))(
    "answers visits and deck checks as the owner of the tables would, on %s (#1167)",
    async (_, path) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await database.rows(sql`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ROLE}`);
        for (const [grant] of [...grantsIn(path)])
          await database.rows(sql.raw(grant.replace(/rehearsal;$/, "pg_database_owner")));
        const requests: Step[] = [
          ...([1, 1].map((id) => ({ do: "visit", id })) as Step[]),
          ...(["claim", "claim", "recover", "release", "age", "sweep"].map((act) => ({
            ...{ do: act, id: 0 },
          })) as Step[]),
        ];
        await fc.assert(
          fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 8 }), async (steps) => {
            expect(await answers(steps, true)).toEqual(await answers(steps, false));
            // A write the role may not make is only logged, as the check goes on without it.
            expect(logged).not.toHaveBeenCalled();
          }),
          { ...runs(8), examples: [[requests]] },
        );
      } finally {
        logged.mockRestore();
        resetSubmissionSweep();
      }
    },
  );
});

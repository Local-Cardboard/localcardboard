import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DB_PACKAGES = new Set([
  "postgres",
  "pg",
  "pg-copy-streams",
  "@electric-sql/pglite",
  "@electric-sql/pglite-postgis",
]);

const DB_IDENT_RE =
  /\b(?:DATABASE_URL|TEST_DATABASE|LOCAL_SOCKET|lcb_test_|pg_stat_activity|pg_database|openTestDatabase|hasRealPostgres|resetShops|resetScryfall|resetTags|watchDatabaseWrites)\b/;

const STATIC_IMPORT_RE =
  /(?:^|[;\n])\s*(?:import|export)\s+(?!type\b)[\s\S]*?\bfrom\s*["']([^"']+)["']|(?:^|[;\n])\s*import\s*["']([^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /(?<![.\w$])import\s*\(([^)]+)\)/g;
const REQUIRE_RE = /(?<![.\w$])require\s*\(([^)]+)\)/g;
const LITERAL_STRING_RE = /^\s*["']([^"']+)["']\s*$/;

// Strips // and /* */ comments while keeping string and template literals intact so prose
// comments mentioning DATABASE_URL don't force unnecessary DB setup, while code literals do.
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      out += " ";
    } else if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i]!;
        out += c;
        i++;
        if (c === "\\" && i < n) {
          out += source[i]!;
          i++;
        } else if (c === quote) {
          break;
        }
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function resolveLocalSpecifier(
  fromFile: string,
  specifier: string,
  srcRoot: string,
): string | null | undefined {
  let base: string;
  if (specifier.startsWith("@/")) {
    base = join(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = resolve(dirname(fromFile), specifier);
  } else {
    return null;
  }
  const candidates = [
    base,
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
    base.replace(/\.mjs$/, ".mts"),
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.mjs`,
    `${base}.js`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

function packageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

/**
 * Conservatively determines whether any test file in `files` can reach Postgres, PGlite,
 * `DATABASE_URL`, or test database helpers via static or literal dynamic imports.
 * Fails closed (returns `true`) on unreadable files, unresolved local imports, or
 * non-literal `import()` / `require()` expressions.
 */
export function anyTestFileNeedsDatabase(files: readonly string[], apiRoot: string): boolean {
  if (files.length === 0) return true;
  const resolvedRoot = resolve(apiRoot);
  const srcRoot = join(resolvedRoot, "src");
  const dbFiles = new Set([
    join(resolvedRoot, "test/db.ts"),
    join(resolvedRoot, "test/worker-databases.ts"),
    join(resolvedRoot, "test/local-postgres-lock.ts"),
    join(resolvedRoot, "test/local-postgres-workers.ts"),
    join(resolvedRoot, "test/test-database.ts"),
    join(srcRoot, "db/index.ts"),
    join(srcRoot, "db/import-client.ts"),
  ]);

  const memo = new Map<string, boolean>();

  function fileNeedsDatabase(file: string, visiting: Set<string>): boolean {
    const absolute = resolve(file);
    const cached = memo.get(absolute);
    if (cached !== undefined) return cached;
    if (dbFiles.has(absolute)) {
      memo.set(absolute, true);
      return true;
    }
    if (visiting.has(absolute)) return false;
    visiting.add(absolute);

    let raw: string;
    try {
      raw = readFileSync(absolute, "utf8");
    } catch {
      memo.set(absolute, true);
      return true;
    }

    const text = stripComments(raw);
    if (DB_IDENT_RE.test(text)) {
      memo.set(absolute, true);
      return true;
    }

    const specifiers: string[] = [];
    for (const match of text.matchAll(STATIC_IMPORT_RE)) {
      const specifier = match[1] ?? match[2];
      if (specifier) specifiers.push(specifier);
    }
    for (const pattern of [DYNAMIC_IMPORT_RE, REQUIRE_RE]) {
      for (const match of text.matchAll(pattern)) {
        const inner = match[1] ?? "";
        const literal = LITERAL_STRING_RE.exec(inner);
        if (!literal?.[1]) {
          memo.set(absolute, true);
          return true;
        }
        specifiers.push(literal[1]);
      }
    }

    for (const specifier of specifiers) {
      if (DB_PACKAGES.has(packageName(specifier))) {
        memo.set(absolute, true);
        return true;
      }
      const resolved = resolveLocalSpecifier(absolute, specifier, srcRoot);
      if (resolved === undefined) {
        memo.set(absolute, true);
        return true;
      }
      if (resolved && fileNeedsDatabase(resolved, visiting)) {
        memo.set(absolute, true);
        return true;
      }
    }

    memo.set(absolute, false);
    return false;
  }

  for (const file of files) {
    if (fileNeedsDatabase(file, new Set())) return true;
  }
  return false;
}

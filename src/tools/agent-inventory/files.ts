import { chmod, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { antigravityInstances, isDirectRead, orMissing, secretPaths } from "../host-files";

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function holdsProtectedPath(
  secrets: string[],
  target: string,
  realTarget?: string,
): boolean {
  const overlaps = (path: string) =>
    secrets.some(
      (secret) => secret === path || secret.startsWith(`${path}/`) || path.startsWith(`${secret}/`),
    );
  return overlaps(target) || (realTarget !== undefined && overlaps(realTarget));
}

export async function realpathOrMissing(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return undefined;
    throw error;
  }
}

export async function isProtectedTarget(secrets: string[], target: string): Promise<boolean> {
  const realTarget = await realpathOrMissing(target);
  if (holdsProtectedPath(secrets, target, realTarget)) return true;
  const tail: string[] = [];
  let cur = target;
  for (;;) {
    const resolved = await realpathOrMissing(cur);
    if (resolved !== undefined) {
      const full = tail.length ? join(resolved, ...tail.reverse()) : resolved;
      return holdsProtectedPath(secrets, target, full);
    }
    const parent = dirname(cur);
    if (parent === cur) return false;
    tail.push(basename(cur));
    cur = parent;
  }
}

export async function readConfig(home: string, file: string): Promise<string | undefined> {
  const real = await orMissing(realpath(file));
  if (real === undefined) return undefined;
  if (!(await isDirectRead(home, file, real))) {
    const secrets = await secretPaths(home, await antigravityInstances(home));
    if (secrets.some((secret) => real === secret || real.startsWith(`${secret}/`)))
      throw new Error(`${file} leads to a key or token file, so it is not read`);
  }
  return orMissing(readFile(real, "utf8"));
}

export function parseJson(file: string, text: string): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} isn't valid JSON`);
  }
  return isObject(parsed) ? parsed : {};
}

export function parseTomlFile(file: string, text: string): Json {
  try {
    return parseToml(text);
  } catch (error) {
    const line = (error as { line?: number }).line;
    throw new Error(`${file} isn't valid TOML${line ? ` (line ${line})` : ""}`);
  }
}

export async function writeAtomically(
  file: string,
  text: string,
  { followLink = true }: { followLink?: boolean } = {},
) {
  const target = followLink ? await realpath(file).catch(() => file) : file;
  const stats = await stat(target).catch(() => undefined);
  const mode = (stats?.isFile() ? stats.mode : 0o644) & 0o777;
  const staging = `${target}.inventory-staging-${process.pid}`;
  try {
    await writeFile(staging, text, { mode });
    await chmod(staging, mode);
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
}

const KEY = String.raw`(?:[A-Za-z0-9_-]+|"[^"\n]*"|'[^'\n]*')`;
const HEADER = new RegExp(
  String.raw`^\s*(\[\[?)\s*(${KEY}(?:\s*\.\s*${KEY})*)\s*\]\]?\s*(?:#.*)?$`,
);

export interface TomlHeader {
  name: string;
  array: boolean;
}

export function tomlHeader(line: string): TomlHeader | undefined {
  const match = HEADER.exec(line);
  if (!match) return undefined;
  return { name: (match[2] ?? "").replace(/\s*\.\s*/g, "."), array: match[1] === "[[" };
}

/** The key segments of a TOML table header, decoded by the TOML parser. */
export function tomlHeaderKeys(name: string): string[] {
  try {
    let at: unknown = parseToml(`[${name}]\n`);
    const keys: string[] = [];
    while (isObject(at)) {
      const entries = Object.entries(at);
      if (entries.length !== 1) break;
      const [key, next] = entries[0]!;
      keys.push(key);
      at = next;
    }
    return keys;
  } catch {
    return [];
  }
}

type MultilineQuote = "" | '"""' | "'''";

function advanceMultiline(line: string, open: MultilineQuote): MultilineQuote {
  let state = open;
  for (let i = 0; i < line.length;) {
    if (state === "") {
      const ch = line[i];
      if (ch === "#") break;
      if (line.startsWith('"""', i)) {
        state = '"""';
        i += 3;
      } else if (line.startsWith("'''", i)) {
        state = "'''";
        i += 3;
      } else if (ch === '"') {
        i++;
        while (i < line.length) {
          if (line[i] === "\\") i += 2;
          else if (line[i] === '"') {
            i++;
            break;
          } else i++;
        }
      } else if (ch === "'") {
        i++;
        while (i < line.length && line[i] !== "'") i++;
        if (i < line.length) i++;
      } else i++;
    } else if (state === '"""') {
      if (line[i] === "\\") {
        i += 2;
      } else if (line.startsWith('"""', i)) {
        let quotes = 3;
        while (quotes < 5 && line[i + quotes] === '"') quotes++;
        i += quotes;
        state = "";
      } else i++;
    } else if (line.startsWith("'''", i)) {
      let quotes = 3;
      while (quotes < 5 && line[i + quotes] === "'") quotes++;
      i += quotes;
      state = "";
    } else i++;
  }
  return state;
}

function headerStates(lines: string[]): (TomlHeader | undefined)[] {
  let state: MultilineQuote = "";
  return lines.map((line) => {
    const header = state === "" ? tomlHeader(line) : undefined;
    state = advanceMultiline(line, state);
    return header;
  });
}

function tableEndWithHeaders(
  lines: string[],
  headers: (TomlHeader | undefined)[],
  start: number,
): number {
  let end = start + 1;
  while (end < lines.length && !headers[end]) end++;
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1] ?? "")) end--;
  return end;
}

/**
 * Removes every TOML assignment targeting `section.<key>` from top-level dotted keys, inline
 * tables, or a `[section]` table, returning the remaining lines, any sibling entries displaced
 * from a sealed top-level inline table, and the removed values.
 */
export function withoutTomlMember(
  lines: string[],
  section: string,
  key: string,
  { array = false, adding = true }: { array?: boolean; adding?: boolean } = {},
): { lines: string[]; displaced: string[]; removed: unknown[] } {
  const headers = headerStates(lines);
  const out: string[] = [];
  const displaced: Json = {};
  const removedValues: unknown[] = [];
  const isBlankOrComment = (line: string) => /^\s*(#.*)?$/.test(line);
  const sealsSection = (chunk: string) => {
    const header = array ? `[[${section}.${key}]]` : `[${section}.${key}]`;
    try {
      parseToml(`${chunk}\n${header}\n`);
      return false;
    } catch {
      return true;
    }
  };

  const filterBody = (body: string[], inSection: boolean) => {
    const kept: string[] = [];
    let removed = false;
    for (let i = 0; i < body.length;) {
      const line = body[i] ?? "";
      if (isBlankOrComment(line)) {
        kept.push(line);
        i++;
        continue;
      }
      let parsed: Json | undefined;
      let chunk = "";
      let end = i + 1;
      for (; end <= body.length; end++) {
        chunk = body.slice(i, end).join("\n");
        try {
          parsed = parseToml(chunk);
          break;
        } catch {
          // Multi-line assignment continues onto the next line.
        }
      }
      if (!parsed) {
        kept.push(line);
        i++;
        continue;
      }
      if (inSection && Object.hasOwn(parsed, key)) {
        removedValues.push(parsed[key]);
        removed = true;
        i = end;
        continue;
      }
      if (!inSection && Object.hasOwn(parsed, section) && isObject(parsed[section])) {
        const hasKey = Object.hasOwn(parsed[section], key);
        if (hasKey || (adding && sealsSection(chunk))) {
          if (hasKey) removedValues.push(parsed[section][key]);
          for (const [sibling, value] of Object.entries(parsed[section])) {
            if (sibling !== key) displaced[sibling] = value;
          }
          removed = true;
          i = end;
          continue;
        }
      }
      kept.push(...body.slice(i, end));
      i = end;
    }
    return { kept, removed };
  };

  for (let at = 0; at < lines.length;) {
    const header = headers[at];
    if (!header) {
      let end = at;
      while (end < lines.length && !headers[end]) end++;
      out.push(...filterBody(lines.slice(at, end), false).kept);
      at = end;
      continue;
    }
    const end = tableEndWithHeaders(lines, headers, at);
    const keys = header.array ? [] : tomlHeaderKeys(header.name);
    if (keys.length === 1 && keys[0] === section) {
      const { kept, removed } = filterBody(lines.slice(at + 1, end), true);
      const hasKeys = kept.some((line) => !isBlankOrComment(line));
      if (!removed || hasKeys) out.push(lines[at] ?? "", ...kept);
      else {
        while (/^\s*#/.test(out.at(-1) ?? "")) out.pop();
        if ((out.length === 0 || out.at(-1)?.trim() === "") && lines[end]?.trim() === "") {
          at = end + 1;
          continue;
        }
      }
      at = end;
      continue;
    }
    out.push(...lines.slice(at, end));
    at = end;
  }

  const displacedLines =
    Object.keys(displaced).length > 0
      ? stringifyToml({ [section]: displaced })
          .trimEnd()
          .split("\n")
      : [];
  return { lines: out, displaced: displacedLines, removed: removedValues };
}

export function tableEnd(lines: string[], start: number): number {
  let end = start + 1;
  while (end < lines.length && !tomlHeader(lines[end] ?? "")) end++;
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1] ?? "")) end--;
  return end;
}

export function withoutTables(
  lines: string[],
  drop: (header: TomlHeader, body: string[]) => boolean,
  { multilineAware = false }: { multilineAware?: boolean } = {},
): string[] {
  const headers = multilineAware ? headerStates(lines) : undefined;
  const out: string[] = [];
  for (let at = 0; at < lines.length;) {
    const header = headers ? headers[at] : tomlHeader(lines[at] ?? "");
    const end = header
      ? headers
        ? tableEndWithHeaders(lines, headers, at)
        : tableEnd(lines, at)
      : at + 1;
    if (!header || !drop(header, lines.slice(at + 1, end))) {
      out.push(...lines.slice(at, end));
      at = end;
      continue;
    }
    while (/^\s*#/.test(out.at(-1) ?? "")) out.pop();
    at = end;
    if ((out.length === 0 || out.at(-1)?.trim() === "") && lines[at]?.trim() === "") at++;
  }
  return out;
}

function canonical(value: unknown): string {
  const prune = (at: unknown): unknown => {
    if (Array.isArray(at)) return at.map(prune);
    if (!isObject(at) || at instanceof Date) return at;
    const entries = Object.entries(at)
      .map(([key, item]) => [key, prune(item)] as const)
      .filter(([, item]) => !(isObject(item) && Object.keys(item).length === 0))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries);
  };
  return JSON.stringify(prune(value));
}

export function checkedTomlEdit(
  file: string,
  before: string,
  after: string,
  expect: (document: Json) => void,
): string {
  const wanted = parseTomlFile(file, before);
  expect(wanted);
  let got: Json;
  try {
    got = parseToml(after);
  } catch {
    throw new Error(`editing ${file} would leave it invalid; it is unchanged`);
  }
  if (canonical(got) !== canonical(wanted))
    throw new Error(`editing ${file} would change more than meant; it is unchanged`);
  return after;
}

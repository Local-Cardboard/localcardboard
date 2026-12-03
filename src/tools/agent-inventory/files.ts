// Reading and writing the agents' config files. A parse error names the file and line but never
// quotes it, since these files can hold tokens. A write replaces the whole file through a staging
// file and one rename, so a crash leaves the old file or the new one. A TOML edit works on lines,
// so comments and every table apply doesn't own stay as written, and it is parsed before writing:
// it must come out as exactly the document the edit meant to make.
import { chmod, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { antigravityInstances, orMissing, secretPaths } from "../host-files";

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A config file's text, or undefined when it's missing. One that resolves into a key or token
 * file is refused, except ~/.claude.json itself, read for Claude's server names alone.
 */
export async function readConfig(home: string, file: string): Promise<string | undefined> {
  const real = await orMissing(realpath(file));
  if (real === undefined) return undefined;
  const claudeJson = join(home, ".claude.json");
  if (!(file === claudeJson && real === claudeJson)) {
    const secrets = await secretPaths(home, await antigravityInstances(home));
    if (secrets.some((secret) => real === secret || real.startsWith(`${secret}/`)))
      throw new Error(`${file} leads to a key or token file, so it is not read`);
  }
  return orMissing(readFile(real, "utf8"));
}

/** Parses a JSON object; the error names the file but quotes none of it. */
export function parseJson(file: string, text: string): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} isn't valid JSON`);
  }
  return isObject(parsed) ? parsed : {};
}

/** Parses TOML; the error gives the file and line but quotes none of it. */
export function parseTomlFile(file: string, text: string): Json {
  try {
    return parseToml(text);
  } catch (error) {
    const line = (error as { line?: number }).line;
    throw new Error(`${file} isn't valid TOML${line ? ` (line ${line})` : ""}`);
  }
}

/** Replaces a file's text in one rename, keeping its mode; through a link, the file it names. */
export async function writeAtomically(file: string, text: string) {
  const target = await realpath(file).catch(() => file);
  const mode = ((await stat(target).catch(() => undefined))?.mode ?? 0o644) & 0o777;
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
  /** The table's dotted name, with no spaces around the dots. */
  name: string;
  /** [[name]], one entry of an array of tables. */
  array: boolean;
}

export function tomlHeader(line: string): TomlHeader | undefined {
  const match = HEADER.exec(line);
  if (!match) return undefined;
  return { name: (match[2] ?? "").replace(/\s*\.\s*/g, "."), array: match[1] === "[[" };
}

/** Where the table opened on line `start` ends: the next header, less the comments and blank lines before it. */
export function tableEnd(lines: string[], start: number): number {
  let end = start + 1;
  while (end < lines.length && !tomlHeader(lines[end] ?? "")) end++;
  while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1] ?? "")) end--;
  return end;
}

/**
 * Drops the tables `drop` picks by header and key lines, with the comment lines right above one,
 * which introduce it. The gap a table leaves keeps a single blank line.
 */
export function withoutTables(
  lines: string[],
  drop: (header: TomlHeader, body: string[]) => boolean,
): string[] {
  const out: string[] = [];
  for (let at = 0; at < lines.length;) {
    const header = tomlHeader(lines[at] ?? "");
    const end = header ? tableEnd(lines, at) : at + 1;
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

/** A value's JSON with keys sorted and empty tables left out, so two documents compare by content. */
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

/**
 * Returns `after` once it parses to exactly the document `expect` makes of `before`'s; throws,
 * quoting neither text, when the line edit changed anything else.
 */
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

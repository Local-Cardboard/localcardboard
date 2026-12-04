import { chmod, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { antigravityInstances, orMissing, secretPaths } from "../host-files";

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
  name: string;
  array: boolean;
}

export function tomlHeader(line: string): TomlHeader | undefined {
  const match = HEADER.exec(line);
  if (!match) return undefined;
  return { name: (match[2] ?? "").replace(/\s*\.\s*/g, "."), array: match[1] === "[[" };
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

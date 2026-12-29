import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Arm C in the blinded evaluation. A larger context needs a new measurement.
const ROOT_BYTES = 606;
const DISCOVERY =
  /(?:^|\/)(?:docs\/agents|\.(?:agents?|codex|claude|cursor|windsurf|gemini)\/(?:skills|commands|rules)|\.github\/(?:copilot-instructions\.md|instructions|skills|agents)|\.clinerules)(?:\/|$)|(?:^|\/)(?:skills-lock\.json|\.cursorrules|\.windsurfrules|GLOSSARY\.md|SKILL\.md)$/i;
const INSTRUCTION = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)(?:\.override|\.local)?\.md$/i;
const OUTSIDE = /(?:^|\/)(?:node_modules|\.worktrees|\.claude\/worktrees)\//;
const EXTERNAL = /^(?:[a-z][\w+.-]*:|\/\/)/i;
// Link syntax starts at a bracket with an even number of backslashes before it. An odd one
// escapes the bracket, which makes it plain text.
const LINK = /(?<=(?<!\\)(?:\\\\)*)\[(?:\\[\s\S]|[^\\[\]])*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const DEFINITION = /^ {0,3}\[((?:\\[\s\S]|[^\\[\]])+)\]:\s+(\S+)/gm;
// npm keeps each command's arguments in its logs, so a deck link given to it stays on disk.
const LINK_COMMAND = /\b(?:npm|npx|bunx?|pnpm|yarn)\b.*--link(?![\w-])/;
const REFERENCE = /(?<=(?<!\\)(?:\\\\)*)\[((?:\\[\s\S]|[^\\[\]])*)\]\[((?:\\[\s\S]|[^\\[\]])*)\]/g;

function headings(text: string) {
  const anchors = new Set<string>();
  for (const [, title] of text.matchAll(/^ {0,3}#{1,6}\s+(.+)$/gm)) {
    const slug = title!
      .replace(REFERENCE, "$1")
      .replace(/(?<=(?<!\\)(?:\\\\)*)\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    let anchor = slug;
    for (let n = 1; anchors.has(anchor); n++) anchor = `${slug}-${n}`;
    anchors.add(anchor);
  }
  return anchors;
}

function linkTargets(file: string, text: string, errors: string[]) {
  const label = (name: string) => name.trim().replace(/\s+/g, " ");
  const definitions = new Set<string>();
  const references = new Set<string>();
  const targets = new Set<string>();
  // A label can wrap within a paragraph. Its definition can appear anywhere in the file.
  const prose = text
    .replace(/^ {0,3}(?:> ?)+/gm, "")
    .replace(/^ {0,3}#{1,6}(?=[ \t]|$).*$/gm, "\n\n$&\n\n");
  for (const block of prose.split(/\r?\n[ \t]*\r?\n/)) {
    // A code span ends at a run of exactly as many backticks as opened it.
    const paragraph = block.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "");
    for (const [, target] of paragraph.matchAll(LINK)) targets.add(target!);
    for (const [, name, target] of paragraph.matchAll(DEFINITION)) {
      definitions.add(label(name!).toLowerCase());
      targets.add(target!);
    }
    for (const [, title, name] of paragraph.matchAll(REFERENCE)) {
      references.add(label(name || title!));
    }
  }
  for (const name of references) {
    if (!definitions.has(name.toLowerCase())) {
      errors.push(`${file} has no definition for [${name}]. Add the link or correct the label`);
    }
  }
  return targets;
}

function checkLinkCommands(file: string, text: string, errors: string[]) {
  // A command can wrap after a backslash, or anywhere in a code span outside a fence.
  const unquoted = text.replace(/^ {0,3}(?:> ?)+/gm, "").replace(/\\\r?\n/g, " ");
  const lines = unquoted.replace(
    /^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1[ \t]*$|(?<!`)(`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[\s\S])*?(?<!`)\2(?!`)/gm,
    (code, fence) => (fence ? code : code.replace(/\s+/g, " ")),
  );
  if (LINK_COMMAND.test(lines)) {
    errors.push(
      `${file} names a package manager and --link in one command or line. Package managers can log a deck link, so never give them one`,
    );
  }
}

function linkedFile(file: string, target: string) {
  const [path] = target.split("#");
  if (!path) return file;
  return join(path.startsWith("/") ? "." : dirname(file), path).replace(/\/$/, "");
}

function checkLinks(
  file: string,
  targets: Set<string>,
  paths: Set<string>,
  anchors: Map<string, Set<string>>,
  errors: string[],
) {
  for (const target of targets) {
    if (EXTERNAL.test(target)) continue;
    const [, fragment] = target.split("#");
    const to = linkedFile(file, target);
    if (!paths.has(to)) {
      errors.push(`${file} links to ${target} but ${to} is missing or untracked`);
    } else if (fragment && !anchors.get(to)?.has(fragment)) {
      errors.push(`${file} links to ${target} but ${to} has no heading #${fragment}`);
    }
  }
}

export function checkGuides(files: ReadonlyMap<string, string>): string[] {
  const errors: string[] = [];
  const paths = new Set<string>();
  const docs = new Map<string, Set<string>>();
  const anchors = new Map<string, Set<string>>();
  for (const [file, text] of files) {
    if (OUTSIDE.test(file)) continue;
    for (let path = file; path !== "."; path = dirname(path)) paths.add(path);
    if (
      DISCOVERY.test(file) ||
      (INSTRUCTION.test(file) && file !== "AGENTS.md" && file !== "CLAUDE.md")
    ) {
      errors.push(
        `${file} conflicts with the root instructions. Keep shared guidance in AGENTS.md`,
      );
    }
    if (file.endsWith(".md") || DISCOVERY.test(file)) checkLinkCommands(file, text, errors);
    if (!file.endsWith(".md")) continue;
    const prose = text.replace(/^ *((?:> *)*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1\2[ \t]*$/gm, "");
    anchors.set(file, headings(prose));
    docs.set(file, linkTargets(file, prose, errors));
  }
  for (const required of ["AGENTS.md", "CLAUDE.md"]) {
    if (!docs.has(required)) errors.push(`${required} is missing. Restore the tracked file`);
  }
  const root = files.get("AGENTS.md");
  if (root !== undefined && (!root.trim() || Buffer.byteLength(root) > ROOT_BYTES)) {
    errors.push(`AGENTS.md must contain 1–${ROOT_BYTES} bytes of shared instructions`);
  }
  if (files.has("CLAUDE.md") && files.get("CLAUDE.md") !== "@AGENTS.md\n") {
    errors.push("CLAUDE.md must contain only @AGENTS.md and a newline");
  }
  for (const [file, targets] of docs) {
    checkLinks(file, targets, paths, anchors, errors);
  }
  return [...new Set(errors)];
}

if (import.meta.main) {
  process.chdir(join(import.meta.dirname, ".."));
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  const files = new Map<string, string>();
  const errors: string[] = [];
  for (const file of tracked) {
    if (!file || OUTSIDE.test(file)) continue;
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() && INSTRUCTION.test(file)) {
      errors.push(`${file} must be a regular file`);
    }
    const read = stat.isFile() && file.endsWith(".md") && !DISCOVERY.test(file);
    files.set(file, read ? readFileSync(file, "utf8") : "");
  }
  errors.push(...checkGuides(files));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  else console.log("Checked instruction size, entry points and links.");
}

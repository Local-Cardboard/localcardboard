import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const INDEX = "docs/adr/README.md";
const RECIPES = ".agents/skills/verify-localcardboard/features";
const SECTIONS = [
  "Sub-features",
  "How to get to it (user POV)",
  "Driving it with lcb-verify",
  "Gotchas",
];
const RECORD = /^docs\/adr\/(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const INSTRUCTION = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)(?:\.override)?\.md$/;
const OUTSIDE = /(?:^|\/)(?:node_modules|\.worktrees|\.claude\/worktrees)\//;
const SOURCE = /\.(?:[cm]?[jt]sx?|rs|sql|sh|ya?ml)$/;
const EXTERNAL = /^(?:[a-z][\w+.-]*:|\/\/)/i;
const LINK = /\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|^ {0,3}\[[^\]]+\]:[ \t]+(\S+)/gm;
const REFERENCE = /\[([^\]\n]*)\]\[([^\]\n]*)\]/g;
const CITATION = /\b(?:decisions? |ADRs?[ -])(\d{1,4}\b(?:(?:, (?:and )?| and |–|-)\d{1,4}\b)*)/gi;

function headings(text: string) {
  const anchors = new Set<string>();
  for (const [, title] of text.matchAll(/^ {0,3}#{1,6}\s+(.+)$/gm)) {
    const slug = title!
      .replace(REFERENCE, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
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

function resolveReferences(file: string, text: string, errors: string[]) {
  const key = (label: string) => label.trim().toLowerCase().replace(/\s+/g, " ");
  const definitions = new Map<string, string>();
  for (const [, name, target] of text.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]+(\S+)/gm)) {
    const label = key(name!);
    if (!definitions.has(label)) definitions.set(label, target!);
  }
  return text.replace(REFERENCE, (link, title, name) => {
    const label = name || title;
    const target = definitions.get(key(label));
    if (target) return `[${title}](${target})`;
    errors.push(`${file} has no definition for [${label}]. Add the link or correct the label`);
    return link;
  });
}

function linkedFile(file: string, target: string) {
  const [path] = target.split("#");
  if (!path) return file;
  return join(path.startsWith("/") ? "." : dirname(file), path).replace(/\/$/, "");
}

function checkLinks(
  file: string,
  text: string,
  paths: Set<string>,
  anchors: Map<string, Set<string>>,
  errors: string[],
) {
  for (const [, label, inline, definition] of text.matchAll(LINK)) {
    const target = (inline ?? definition)!;
    if (EXTERNAL.test(target)) continue;
    const [, fragment] = target.split("#");
    const to = linkedFile(file, target);
    if (!paths.has(to)) {
      errors.push(`${file} links to ${target} but ${to} is missing or untracked`);
    } else if (fragment && !anchors.get(to)?.has(fragment)) {
      errors.push(`${file} links to ${target} but ${to} has no heading #${fragment}`);
    }
    const cited = /^(?:(?:decision|ADR)[ -])?(\d+)$/i.exec(label ?? "");
    const record = RECORD.exec(to);
    if (cited && record && Number(cited[1]) !== Number(record[1])) {
      errors.push(`${file} labels ${target} as ${label}. Match the decision number to the file`);
    }
  }
}

function checkCitations(
  file: string,
  text: string,
  records: Map<number, string>,
  errors: string[],
) {
  const plain = text
    .replace(LINK, (_, label, path) => (!path || EXTERNAL.test(path) ? "" : label))
    .replace(/\s+/g, " ");
  for (const [, list] of plain.matchAll(CITATION)) {
    for (const [range, first, last] of list!.matchAll(/(\d+)(?:[–-](\d+))?/g)) {
      if (last && Number(last) < Number(first)) {
        errors.push(
          `${file} cites decisions ${range} in reverse order. Put the lower number first`,
        );
      }
      for (let id = Number(first); id <= Number(last ?? first); id++) {
        if (!records.has(id))
          errors.push(`${file} cites decision ${id} but docs/adr has no such record`);
      }
    }
  }
}

function checkRecipe(file: string, text: string, errors: string[]) {
  const [intro = "", ...sections] = text.trim().split(/^ {0,3}##[ \t]+/gm);
  const [title, ...summary] = intro.split("\n");
  if (!/^# +\S/.test(title!) || (text.match(/^ {0,3}#[ \t]+/gm) ?? []).length !== 1) {
    errors.push(`${file} must start with one # title`);
  }
  const paragraph = summary.join("\n").trim();
  if (!paragraph || /\n\s*\n/.test(paragraph)) {
    errors.push(`${file} needs one paragraph about the player's action after the title`);
  }
  const bodies = sections.map((section, i) => {
    const [heading, ...lines] = section.split("\n");
    return heading!.trim() === SECTIONS[i] ? lines.join("\n").trim() : "";
  });
  if (bodies.length !== SECTIONS.length || bodies.includes("")) {
    errors.push(`${file} needs these nonempty ## sections in order: ${SECTIONS.join(", ")}`);
    return;
  }
  const [features, , driving] = bodies;
  for (const line of features!.split("\n")) {
    if (line.trim() && !/^- `[^\s`]+`\s+\S/.test(line)) {
      errors.push(
        `${file} needs one line per sub-feature, such as "- \`ID\` describes the behavior"`,
      );
      break;
    }
  }
  if (!driving!.startsWith("Preconditions:")) {
    errors.push(`${file} must start the driving section with Preconditions:`);
  }
}

function checkIndex(records: Map<number, string>, docs: Map<string, string>, errors: string[]) {
  function replacement(file: string, text: string) {
    const plain = text.replaceAll("**", "").replaceAll("__", "");
    const marker = /(?:^|[.!?|])[ \t]*(?:Replaced|Superseded) by (?:decision )?/im.exec(plain);
    if (!marker) return;
    const target = /^\[(\d+)\]\(([^)]+)\)/.exec(plain.slice(marker.index + marker[0].length));
    if (!target || records.get(Number(target[1])) !== linkedFile(file, target[2]!)) {
      errors.push(
        `${file} needs a replacement link to a numbered decision. Found ${target?.[0] ?? marker[0]}`,
      );
      return;
    }
    return Number(target[1]);
  }

  const indexed = new Set<number>();
  const next = new Map<number, number>();
  for (const row of docs.get(INDEX)?.split("\n") ?? []) {
    const entry = /^\|\s*\[(\d+)\]\(([^)]+)\)\s*\|/.exec(row);
    if (!entry) continue;
    const id = Number(entry[1]);
    const file = records.get(id);
    if (!file || linkedFile(INDEX, entry[2]!) !== file) {
      errors.push(`${INDEX} entry ${id} must link to its own record. Found ${entry[2]}`);
      continue;
    }
    if (indexed.has(id)) errors.push(`${INDEX} lists ${file} more than once`);
    indexed.add(id);
    const listed = replacement(INDEX, row);
    const actual = replacement(file, docs.get(file)!);
    if (listed !== actual) {
      errors.push(
        `${file} and ${INDEX} disagree on the replacement for decision ${id} (${actual ?? "none"} vs ${listed ?? "none"})`,
      );
    }
    if (actual !== undefined) next.set(id, actual);
  }
  for (const [id, file] of records) {
    if (!indexed.has(id)) errors.push(`${INDEX} needs an entry for ${file}`);
    const chain = new Set<number>();
    let at = id;
    while (next.has(at)) {
      if (chain.has(at)) {
        const cycle = [...chain, at].join(" -> ");
        errors.push(`${file} has a replacement cycle through ${cycle}`);
        break;
      }
      chain.add(at);
      at = next.get(at)!;
    }
  }
}

export function checkGuides(files: ReadonlyMap<string, string>): string[] {
  const errors: string[] = [];
  const records = new Map<number, string>();
  const paths = new Set<string>();
  const docs = new Map<string, string>();
  const anchors = new Map<string, Set<string>>();
  for (const [file, text] of files) {
    if (OUTSIDE.test(file)) continue;
    for (let path = file; path !== "."; path = dirname(path)) paths.add(path);
    if (INSTRUCTION.test(file) && file !== "AGENTS.md" && file !== "CLAUDE.md") {
      errors.push(
        `${file} conflicts with the root instructions. Keep shared guidance in AGENTS.md`,
      );
    }
    if (SOURCE.test(file)) {
      const comments = [...text.matchAll(/^[ \t]*(?:\/\/|#|--|\*)[ \t]+(.+)$/gm)];
      if (comments.length) docs.set(file, comments.map((line) => line[1]).join(" "));
      continue;
    }
    if (!file.endsWith(".md")) continue;
    if (dirname(file) === "docs/adr" && file !== INDEX) {
      const match = RECORD.exec(file);
      if (!match) errors.push(`${file} must be named NNNN-slug.md`);
      else {
        const id = Number(match[1]);
        if (records.has(id)) errors.push(`${file} duplicates decision ${id} in ${records.get(id)}`);
        records.set(id, file);
      }
    }
    const prose = text.replace(/^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1 *$/gm, "");
    if (dirname(file) === RECIPES && file !== `${RECIPES}/README.md`) {
      checkRecipe(file, prose, errors);
    }
    anchors.set(file, headings(prose));
    docs.set(file, resolveReferences(file, prose.replace(/`[^`\n]*`/g, ""), errors));
  }
  for (const required of ["AGENTS.md", "CLAUDE.md", INDEX]) {
    if (!docs.has(required)) errors.push(`${required} is missing. Restore the tracked file`);
  }
  if (files.has("CLAUDE.md") && files.get("CLAUDE.md") !== "@AGENTS.md\n") {
    errors.push("CLAUDE.md must contain only @AGENTS.md and a newline");
  }
  for (const [file, text] of docs) {
    if (file.endsWith(".md")) checkLinks(file, text, paths, anchors, errors);
    checkCitations(file, text, records, errors);
  }
  checkIndex(records, docs, errors);
  return [...new Set(errors)];
}

if (import.meta.main) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0");
  const files = new Map<string, string>();
  for (const file of tracked) {
    if (file && !OUTSIDE.test(file) && existsSync(file)) {
      files.set(file, file.endsWith(".md") || SOURCE.test(file) ? readFileSync(file, "utf8") : "");
    }
  }
  const errors = checkGuides(files);
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  else console.log("Guide links, instructions and decision references passed.");
}

// Replaces one section of a PR's body with a file's text, adds it where the
// order in docs/agents/pull-requests.md, "The PR body", puts it, or takes it
// out (#377). It writes to GitHub through gh, so run it inside this repo's
// clone. npm takes a --flag before `--` as its own, so --remove goes after it:
//
//   npm run pr:body 372 Decided decided.md
//   npm run pr:body 372 "Review comments turned down" turned-down.md
//   npm run pr:body -- 372 "Only CodeRabbit" --remove
//
// A section is a `## ` heading of SECTIONS (any case, in the argument and the
// body) and runs to the next `## ` heading or the footer line (`🤖 Generated
// with …`); lines inside a ``` or ~~~ code fence are never either. The file's
// blank lines at the start and whitespace at the end are dropped, its first
// line's indentation kept. The `Closes #<n>` lines
// above the first heading, the footer and all below it (an outside reviewer's
// summary) stay as they are. The body is read, that section changed, and the
// body written back whole; a failed read writes nothing. A relative path is
// read from the folder npm was run in (npm's INIT_CWD).
//
// Exit codes: 0 written (or nothing to remove), 1 GitHub's read or write failed,
// 2 a wrong argument, a section not in SECTIONS, or a file that can't be read,
// is empty, has a `## ` heading outside a fence or a fence that never closes
// (nothing written).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GithubError, githubReader } from "./pr-check/github";
import { githubMerger } from "./pr-check/merge";
import type { PrMerger, PrReader } from "./pr-check/types";
import { prNumber } from "./pr-check/report";

const USAGE = "Usage: npm run pr:body -- <PR number> <section> <file | --remove>";

/** The headings our PR bodies use, in their order (pull-requests.md, "The PR body"). */
const SECTIONS = [
  "Your decision, Ronny",
  "Summary",
  "Evidence",
  "Merge Danger",
  "Decided",
  "Review comments turned down",
  "Only CodeRabbit", // the reviewer on trial's ("What is set where")
  "Only Hydrogen",
];

export type PrBodyDeps = {
  github: Pick<PrReader, "wording">;
  merger: Pick<PrMerger, "editBody">;
  readFile: (path: string) => string;
  print: (line: string) => void;
};

/** pr:body itself: changes the one section, returns the exit code. */
export async function runPrBody(args: string[], deps: PrBodyDeps): Promise<number> {
  const [prArg, sectionArg, file, ...rest] = args;
  const pr = prNumber(prArg); // #375: 372 or #372; refuses 0 and a number too long to hold exactly
  if (pr === null || file === undefined || rest.length > 0) {
    deps.print(USAGE);
    return 2;
  }
  const name = SECTIONS.find((known) => known.toLowerCase() === sectionArg?.toLowerCase());
  if (!name) {
    deps.print(`"${sectionArg}" isn't a section of ours. They are: ${SECTIONS.join("; ")}.`);
    deps.print(USAGE);
    return 2;
  }
  let text: string | null = null;
  if (file !== "--remove") {
    try {
      // Blank lines at the start and whitespace at the end go; the first line's
      // indentation (an indented code block) stays.
      text = deps
        .readFile(file)
        .replace(/^(?:[ \t]*\r?\n)+/, "")
        .trimEnd();
    } catch (error) {
      deps.print(`Couldn't read ${file}: ${(error as Error).message}`);
      return 2;
    }
    if (text.trim() === "") {
      deps.print(`${file} is empty; to take the section out, use --remove.`);
      return 2;
    }
    // A fence left open would swallow every later section on the next edit.
    const lines = unfenced([...text.split("\n"), "the line after the text"]);
    if (lines.at(-1) === undefined) {
      deps.print(`${file} has a code fence that never closes.`);
      return 2;
    }
    const heading = lines.findIndex((line) => line?.startsWith("## "));
    if (heading !== -1) {
      deps.print(
        `${file} has a \`## \` heading of its own (line ${heading + 1}); use \`### \` inside a section.`,
      );
      return 2;
    }
  }

  let body: string;
  try {
    body = (await deps.github.wording(pr)).body;
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read #${pr}'s body: ${error.message}. Nothing written.`);
    return 1;
  }
  const changed = withSection(body, name, text);
  if (changed === null) {
    deps.print(`#${pr}: no "${name}" section to remove; nothing written.`);
    return 0;
  }
  try {
    await deps.merger.editBody(pr, changed.body);
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't write #${pr}'s body: ${error.message}`);
    return 1;
  }
  deps.print(`#${pr}: "${name}" ${changed.done}.`);
  return 0;
}

/**
 * The body with the named section set to `text` (null: taken out), and what was
 * done; null when there was no such section to take out.
 */
function withSection(body: string, name: string, text: string | null) {
  const lines = body.split("\n");
  const outside = unfenced(lines);
  const footer = outside.findIndex((line) => line?.startsWith("🤖 Generated with"));
  const end = footer === -1 ? lines.length : footer;
  const starts = outside.flatMap((line, at) => (at < end && line?.startsWith("## ") ? [at] : []));
  const head = lines.slice(0, starts[0] ?? end);
  const sections = starts.map((start, k) => ({
    name: lines[start]!.slice(3).trim(),
    lines: lines.slice(start, starts[k + 1] ?? end),
  }));
  const fresh = text === null ? [] : [`## ${name}`, "", ...text.split("\n"), ""];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const at = sections.findIndex((section) => same(section.name, name));
  let done;
  if (at !== -1) {
    sections[at]!.lines = fresh;
    done = text === null ? "removed" : "replaced";
  } else if (text === null) return null;
  else {
    const order = (section: { name: string }) =>
      SECTIONS.findIndex((known) => same(known, section.name));
    const before = sections.findIndex((section) => order(section) > SECTIONS.indexOf(name));
    const place = before === -1 ? sections.length : before;
    const above = place === 0 ? head : sections[place - 1]!.lines;
    if (above.length > 0 && above.at(-1) !== "") above.push("");
    sections.splice(place, 0, { name, lines: fresh });
    done = "added";
  }
  const all = [...head, ...sections.flatMap((section) => section.lines), ...lines.slice(end)];
  return { body: all.join("\n"), done };
}

/**
 * The lines with those inside a code fence (``` or ~~~, and the fence lines
 * themselves) blanked to undefined, so a `## ` or footer line there is text.
 */
function unfenced(lines: string[]): (string | undefined)[] {
  let fence: string | null = null; // the opening run, e.g. "````"
  return lines.map((line) => {
    const run = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (run) fence = run;
      return run ? undefined : line;
    }
    if (run && run[0] === fence[0] && run.length >= fence.length && line.trim() === run)
      fence = null;
    return undefined;
  });
}

if (process.argv[1]?.endsWith("pr-body.ts")) {
  process.exitCode = await runPrBody(process.argv.slice(2), {
    github: githubReader(),
    merger: githubMerger(),
    readFile: (path) => readFileSync(resolve(process.env.INIT_CWD ?? ".", path), "utf8"),
    print: (line) => console.log(line),
  });
}

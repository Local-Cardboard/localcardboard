// A PreToolUse hook on Bash (.claude/settings.json): refuses a PR or commit
// message that could close an issue by accident. GitHub closes issue N when a
// merged PR's body, or a commit that reaches main, has close, fix or resolve
// (any form) right before #N, whatever surrounds it: on Nov 11, 2026, PR #283's
// "It does not" wording before that phrase shut issue 235 on merge. The squash
// merge copies the branch's commit messages into main, so those count too.
//
// One rule, so no wording slips through: a closing phrase may only stand as a
// line of its own that starts a sentence (`Closes #286`, `- Fixes #12, fixes
// #13`). Anywhere else (mid-sentence, after "not", wrapped onto a new line) it
// is refused, with the wording to use instead.
//
// It reads `gh pr create` and `gh pr edit` (their whole command text, an inline
// --body or heredoc, and any --body-file / -F file, relative to the hook's
// `cwd`), `git commit` the same way, and on `gh pr merge <n>` the PR's real
// body and commit messages from GitHub, since that is what the merge writes.
// Tests: test/closing-words.test.ts.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const KEYWORD = String.raw`(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)`;
// #12, owner/repo#12, or an issue URL, as GitHub links them.
const REFERENCE = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+`;
const CLOSING = new RegExp(String.raw`\b${KEYWORD}:?\s+(${REFERENCE})`, "gi");
const CLOSE = String.raw`${KEYWORD}:?\s+(?:${REFERENCE})`;
/** A line that is only closing phrases: `Closes #1`, `- Fixes #2, fixes #3.` */
const OWN_LINE = new RegExp(
  String.raw`^\s*(?:[-*]\s+)?${CLOSE}(?:\s*(?:,|and)\s*(?:${CLOSE}|${REFERENCE}))*\s*\.?\s*$`,
  "i",
);

/** The issue references a text names after a closing word anywhere but on a line of their own. */
export function strayCloses(text) {
  const lines = text.split("\n");
  const found = [];
  lines.forEach((line, i) => {
    const prev = (lines[i - 1] ?? "").trim();
    // A line of its own that starts a sentence: the line before it is blank,
    // ends a sentence, is a closing line too, or opens a heredoc.
    const own =
      OWN_LINE.test(line) &&
      (prev === "" || /[.!?]$/.test(prev) || OWN_LINE.test(prev) || prev.includes("<<"));
    if (own) return;
    // A phrase wrapped across the line break counts on the line it starts on.
    for (const m of (line + "\n" + (lines[i + 1] ?? "")).matchAll(CLOSING))
      if (m.index < line.length) found.push(m[1]);
  });
  return found;
}

const WATCHED = /\bgh\s+pr\s+(?:create|edit)\b|\bgit\s+commit\b/;
// gh pr merge and its arguments, up to the end of that command.
const MERGE = /\bgh\s+pr\s+merge\b((?:\s+(?!&&|\||;)\S+)*)/g;

/**
 * The command as the shell runs it, without the text of its messages: heredoc
 * bodies go, and a quoted string keeps its words joined, so "Document gh pr
 * merge" in a message isn't read as a command, while a quoted "7" stays 7.
 */
function commandWords(command) {
  return command
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, "")
    .replace(/\$?'([^']*)'|"((?:[^"\\]|\\.)*)"/g, (_, a, b) => (a ?? b).replace(/\s+/g, "_"));
}

/** Bash's $'…' escapes, as the command receives them. */
const unescape = (s) =>
  s.replace(/\\([ntr'"\\])/g, (_, c) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c);
const FILE_FLAG = /(?:--body-file|--file|-F)[=\s]+("[^"]+"|'[^']+'|\S+)/g;
// An inline message: its text is put on lines of its own, as GitHub will see it.
const INLINE =
  /(--body|--message|--title|--subject|-[bmt])[=\s]+("(?:[^"\\]|\\.)*"|\$'(?:[^'\\]|\\.)*'|'[^']*')/g;

/**
 * What a PR's squash merge would write: its title, body and commits' messages.
 * Null when GitHub can't be read, so the merge waits rather than going unchecked.
 */
function fromGitHub(number, cwd) {
  const jq =
    '[.title, .body, (.commits[] | .messageHeadline + "\\n\\n" + .messageBody)] | join("\\n\\n")';
  const args = ["pr", "view", ...(number ? [number] : []), "--json", "title,body,commits"];
  const r = spawnSync("gh", [...args, "--jq", jq], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

const UNREAD = "\u0000unread";

/** What a Bash command would send to GitHub, or null when it sends no message. */
export function messageOf(
  command,
  { cwd = process.cwd(), read = (p) => readFileSync(p, "utf8"), github = fromGitHub } = {},
) {
  const words = commandWords(command);
  const merges = [...words.matchAll(MERGE)];
  if (!merges.length && !WATCHED.test(words)) return null;
  let text = command.replace(INLINE, (_, flag, quoted) => {
    const inner = quoted.startsWith("$") ? unescape(quoted.slice(2, -1)) : quoted.slice(1, -1);
    return `${flag}\n\n${inner}\n\n`;
  });
  for (const [, raw] of command.matchAll(FILE_FLAG)) {
    const path = raw.replace(/^["']|["']$/g, "");
    if (path === "-") continue; // stdin: a heredoc, already in the command text
    try {
      text += "\n\n" + read(resolve(cwd, path));
    } catch {
      // Not there (yet), or a $VAR: the command text is all there is to check.
    }
  }
  // Every merge in the call; no number means the branch's own PR.
  for (const [, args] of merges) {
    const number = /(?:^|\s)#?(\d+)(?=\s|$)/.exec(args)?.[1] ?? "";
    const pr = github(number, cwd);
    if (pr === null) return UNREAD;
    text += "\n\n" + pr;
  }
  return text;
}

function main() {
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    let event;
    try {
      event = JSON.parse(input);
    } catch {
      process.exit(0);
    }
    const text = messageOf(event.tool_input?.command ?? "", { cwd: event.cwd ?? process.cwd() });
    if (text === UNREAD) {
      console.error(
        "Blocked: couldn't read this PR's title, body and commits from GitHub to check them for closing phrases (closing-words.mjs). Run the merge again.",
      );
      process.exit(2);
    }
    const refs = text ? strayCloses(text) : [];
    if (!refs.length) process.exit(0);
    console.error(
      `Blocked: this message names ${[...new Set(refs)].join(", ")} after close, fix or resolve, which GitHub acts on when it merges, even after "not" or mid-sentence. To close an issue, put "Closes #N" on a line of its own. For a PR that is only part of an issue, write "Progress on #N" and say what is left without those words beside the number (docs/agents/greptile.md, "A ticket's PR"). On gh pr merge, fix the PR body (gh pr edit) or the commit message first.`,
    );
    process.exit(2);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

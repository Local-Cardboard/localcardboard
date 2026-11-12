// A PreToolUse hook on Bash (.claude/settings.json): refuses a `gh pr merge`
// that would close an issue by accident. GitHub closes issue N when a merged
// PR's title or body, or the squash commit it writes to main, has close, fix
// or resolve (any form) right before #N, whatever surrounds it: on Nov 11,
// 2026, PR #283's "It does not" wording before that phrase shut issue 235.
//
// One rule, so no wording slips through: a closing phrase may only stand as a
// line of its own that starts a sentence (the word, then the number, alone on
// the line). Anywhere else (mid-sentence, after "not", wrapped onto a new line)
// the merge is refused, with what to change.
//
// It checks at the merge because that is when GitHub acts, and because there
// it can read what will land from GitHub itself: the PR's title and body, and
// the squash commit's subject and body, which are the merge's own --subject /
// --body when given and otherwise the PR title and the branch's commit
// messages (a --merge or --rebase lands the commits too). It reads only a
// plain merge, one per call, optionally after `cd <dir> &&`; any other form
// (variables, heredocs, subshells, if/while) is refused with the plain form to
// use, since guessing at shell is where earlier versions let merges through.
// Tests: test/closing-words.test.ts.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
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
    // ends a sentence, or is a closing line too.
    const own = OWN_LINE.test(line) && (prev === "" || /[.!?]$/.test(prev) || OWN_LINE.test(prev));
    if (own) return;
    // A phrase wrapped across the line break counts on the line it starts on.
    for (const m of (line + "\n" + (lines[i + 1] ?? "")).matchAll(CLOSING))
      if (m.index < line.length) found.push(m[1]);
  });
  return found;
}

/**
 * A command's words as the shell splits them, quotes undone, each marked when
 * any of it was quoted, with `;`, `&&`, `||`, `|`, `&` and line breaks as
 * words of their own; a backslash at a line's end continues it, and `#`
 * starts a comment. Only for the plain commands `plainShell` lets through.
 */
export function shellWords(command) {
  const words = [];
  let word = null;
  const add = (s, quoted) => {
    word ??= { text: "", quoted: false };
    word.text += s;
    word.quoted ||= quoted;
  };
  const push = () => {
    if (word) words.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      add(command.slice(i + 1, end < 0 ? undefined : end), true);
      i = end < 0 ? command.length : end;
    } else if (c === '"') {
      let s = "";
      for (i++; i < command.length && command[i] !== '"'; i++)
        if (command[i] === "\\" && command[i + 1] === "\n")
          i++; // a line continued
        else s += command[i] === "\\" && /["\\$`]/.test(command[i + 1]) ? command[++i] : command[i];
      add(s, true);
    } else if (c === "\\" && command[i + 1] === "\n") {
      i++; // a line continued
    } else if (c === "\\" && i + 1 < command.length) {
      add(command[++i], true);
    } else if (c === "#" && !word) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++; // a comment
    } else if (/[;&|\n]/.test(c)) {
      push();
      const pair = command.slice(i, i + 2);
      const op = pair === "&&" || pair === "||" ? pair : c;
      words.push({ text: op, quoted: false, op: true });
      i += op.length - 1;
    } else if (/\s/.test(c)) push();
    else add(c, false);
  }
  push();
  return words;
}

/**
 * Whether a command is plain enough to read for certain: no expansion or
 * substitution ($, backticks, also inside double quotes), no subshell, brace
 * group, redirect or heredoc. Single-quoted text is literal, so it may hold
 * anything.
 */
export function plainShell(command) {
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      else if (c === "$" || c === "`") return false;
    } else if (c === "\\") i++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(command[i - 1])))
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    else if (/[$`(){}<>]/.test(c)) return false;
  }
  return quote === null;
}

// Commands that run another command given to them as text.
const RUNNERS =
  /^(bash|sh|zsh|dash|eval|ssh|sudo|xargs|env|timeout|nohup|exec|command|time|watch)$/;
const KEYWORDS = /^(if|then|elif|else|fi|while|until|do|done|for|in|case|esac|select|function|!)$/;
// gh pr merge's options that take a value, so their value isn't taken for the PR.
const MESSAGE = new Set(["-t", "--subject", "-b", "--body", "-F", "--body-file"]);
const VALUED = new Set(["--match-head-commit", "-A", "--author-email", "-R", "--repo"]);

export const PLAIN =
  'run the merge as a plain command of its own, `gh pr merge <n> --squash [--subject "…"] [--body "…" | --body-file <file>] …`, optionally after `cd <dir> &&`: no $variables, backticks, heredocs, subshells, pipes, &, if/while, bash -c or --auto, one merge per call.';

/**
 * Where a simple command's words ask gh (by name or path) for a merge: `pr`
 * after it, then `merge` with only flags between them (gh pr -R o/r merge),
 * whatever their quoting. Null when they don't.
 */
function mergeAt(c) {
  const gh = c.findIndex((w) => GH.test(w));
  for (let i = gh + 1; gh >= 0 && i < c.length; i++) {
    if (c[i] !== "pr") continue;
    let j = i + 1;
    while (c[j]?.startsWith("-")) j += c[j] === "-R" || c[j] === "--repo" ? 2 : 1;
    if (c[j] === "merge") return { pr: i, merge: j };
  }
  return null;
}

const GH = /(^|\/)gh$/;

/** A path with a leading ~ as the shell expands it, unless it was quoted. */
const home = (p, quoted) => (quoted ? p : p.replace(/^~(?=\/|$)/, homedir()));

/**
 * The `gh pr merge` in a command: the PR it names ("" for the branch's own),
 * its repo, where it runs, and its own squash subject and body, if given. A
 * `problem` instead when the command asks for a merge in a form the hook
 * can't read for certain, so it refuses rather than guesses.
 */
export function mergesIn(
  command,
  { cwd = process.cwd(), read = (p) => readFileSync(p, "utf8") } = {},
) {
  const words = shellWords(command);
  // A merge handed to another command as text: bash -c 'gh pr merge 7'.
  const nested =
    words.some((w) => w.quoted && /\bgh\b[\s\S]*\bpr\b[\s\S]*\bmerge\b/.test(w.text)) &&
    words.some((w) => !w.quoted && RUNNERS.test(w.text));
  if (nested) return { merges: [], problem: "It runs its merge through another command." };
  // The command's simple commands, each with the operator before it and its
  // leading VAR=value assignments. A line break after && or | continues it.
  const commands = [{ op: null, env: [], words: [], quoted: [] }];
  for (const [i, w] of words.entries()) {
    const last = commands.at(-1);
    if (w.op && w.text === "\n" && words[i - 1]?.op) continue;
    if (w.op) commands.push({ op: w.text, env: [], words: [], quoted: [] });
    else if (!last.words.length && !w.quoted && /^\w+=/.test(w.text)) last.env.push(w.text);
    else {
      last.words.push(w.text);
      last.quoted.push(w.quoted);
    }
  }
  const simple = commands.filter((x) => x.env.length || x.words.length);
  const m = simple.findIndex((x) => mergeAt(x.words));
  // Shell the hook can't follow could hide a merge: (gh pr merge 7), $(…).
  if (!plainShell(command) && (m >= 0 || /\bpr\b[\s\S]*\bmerge\b/.test(command)))
    return { merges: [], problem: "It has a shell form the hook can't follow." };
  if (m < 0) return { merges: [], problem: null };
  // A keyword only where a command starts: --body done is a message.
  if (simple.some((x) => !x.env.length && KEYWORDS.test(x.words[0])))
    return { merges: [], problem: "It has a shell form the hook can't follow." };
  if (simple.some((x, k) => k !== m && mergeAt(x.words)))
    return { merges: [], problem: "It has more than one merge." };
  // A pipe or & runs the commands beside the merge, at the same time.
  if (words.some((w) => w.op && (w.text === "|" || w.text === "&")))
    return { merges: [], problem: "It runs another command alongside its merge (| or &)." };
  let dir = cwd;
  for (const [k, { env, words: c, quoted }] of simple.slice(0, m).entries()) {
    // gh's repo or host set apart from the merge itself: `export GH_REPO=…`.
    if ([...env, ...c].some((w) => /^GH_(REPO|HOST)=/.test(w)))
      return { merges: [], problem: "It sets GH_REPO or GH_HOST apart from the merge." };
    // Only `cd <dir> &&` before it, so the folder read is the one it runs in.
    if (env.length || c[0] !== "cd" || c.length !== 2 || simple[k + 1].op !== "&&")
      return { merges: [], problem: "Something other than `cd <dir> &&` comes before its merge." };
    dir = resolve(dir, home(c[1], quoted[1]));
  }
  const { env, words: c, quoted } = simple[m];
  const at = /** @type {{ pr: number, merge: number }} */ (mergeAt(c));
  if (/^\w+=/.test(c[0]))
    return { merges: [], problem: `Write ${c[0].split("=")[0]}= unquoted before the merge.` };
  if (!GH.test(c[0])) return { merges: [], problem: "Its merge doesn't start the command." };
  if (env.some((e) => e.startsWith("GH_HOST="))) return { merges: [], problem: "It sets GH_HOST." };
  let repo = env.find((e) => e.startsWith("GH_REPO="))?.slice(8) ?? "";
  // Repo flags may come before pr or between pr and merge: gh pr -R o/r merge.
  for (let j = 1; j < at.merge; j++)
    if (j === at.pr) continue;
    else if (c[j] === "-R" || c[j] === "--repo") repo = c[++j] ?? "";
    else if (c[j].startsWith("--repo=")) repo = c[j].slice(7);
    else if (/^-R./.test(c[j])) repo = c[j].slice(c[j][2] === "=" ? 3 : 2);
    else return { merges: [], problem: `It has ${c[j]} before pr merge.` };
  const merge = { pr: "", repo, subject: null, body: null, squash: false, cwd: dir };
  for (let j = at.merge + 1; j < c.length; j++) {
    // --flag=value, or a short flag with its value attached (-b"text", -Ffile).
    const word = c[j];
    const short = /^-[btFRA]./.test(word);
    const eq = short ? 2 : word.startsWith("--") ? word.indexOf("=") : -1;
    const flag = eq < 0 ? word : word.slice(0, eq);
    const attached = short ? word.slice(word[2] === "=" ? 3 : 2) : word.slice(eq + 1);
    const value = () => (eq < 0 ? (c[++j] ?? "") : attached);
    if (flag === "-s" || flag === "--squash") merge.squash = true;
    if (flag === "--auto")
      return { merges: [], problem: "It merges later (--auto), after the check has run." };
    if (MESSAGE.has(flag)) {
      const v = value();
      if (flag === "-t" || flag === "--subject") merge.subject = v;
      else if (flag === "-b" || flag === "--body") merge.body = v;
      else if (v === "-") return { merges: [], problem: "Its body comes on stdin." };
      else {
        try {
          // Bash expands ~ only at the start of a word of its own.
          merge.body = read(resolve(dir, eq < 0 ? home(v, quoted[j]) : v));
        } catch {
          return { merges: [], problem: `Its body file ${v} can't be read.` };
        }
      }
    } else if (VALUED.has(flag)) {
      const v = value();
      if (flag === "-R" || flag === "--repo") merge.repo = v;
    } else if (!flag.startsWith("-") && !merge.pr) merge.pr = flag;
  }
  return { merges: [merge], problem: null };
}

/**
 * The PR's title, body and commit messages from GitHub, or null when it can't
 * be read. CLOSING_WORDS_PRS, a JSON map of PR to that, stands in for GitHub
 * in the tests.
 */
function fromGitHub(pr, repo, cwd) {
  if (process.env.CLOSING_WORDS_PRS) return JSON.parse(process.env.CLOSING_WORDS_PRS)[pr] ?? null;
  const args = ["pr", "view", ...(pr ? [pr] : []), ...(repo ? ["-R", repo] : [])];
  const r = spawnSync("gh", [...args, "--json", "title,body,commits"], { cwd, encoding: "utf8" });
  if (r.status !== 0) return null;
  try {
    const { title, body, commits } = JSON.parse(r.stdout);
    return {
      title,
      body,
      commits: commits.map((c) => `${c.messageHeadline}\n\n${c.messageBody}`),
    };
  } catch {
    return null;
  }
}

/**
 * Why a command's merge is refused, or null when it may go ahead: a form the
 * hook can't read, a PR GitHub won't show, or a closing phrase that isn't a
 * line of its own in the PR's title or body or the commit the merge writes.
 */
export function verdict(command, { cwd = process.cwd(), read, github = fromGitHub } = {}) {
  const { merges, problem } = mergesIn(command, { cwd, read });
  if (problem) return `the closing-words hook can't check this merge. ${problem} So ${PLAIN}`;
  for (const m of merges) {
    const pr = github(m.pr, m.repo, m.cwd);
    if (!pr)
      return "couldn't read this PR's title, body and commits from GitHub to check them for closing phrases. Run the merge again.";
    // A squash writes one commit, from --subject/--body or the PR and its
    // commits; a merge or rebase also lands every commit as it is.
    const commits = pr.commits.join("\n\n");
    const squashed = m.squash ? (m.body ?? commits) : [m.body ?? "", commits].join("\n\n");
    const refs = [
      ...new Set(strayCloses([pr.title, pr.body, m.subject ?? pr.title, squashed].join("\n\n"))),
    ];
    if (refs.length)
      return `merging would close ${refs.join(", ")}. GitHub acts on close, fix or resolve beside an issue number anywhere in a PR's title or body or its squash commit, even after "not" or mid-sentence; a closing phrase may only stand as a line of its own. Fix the PR's title or body with gh pr edit (a PR that is only part of an issue says "Progress on #N", docs/agents/greptile.md); for the branch's commit messages, give the merge a clean squash message with --body.`;
  }
  return null;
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
    const why = verdict(event.tool_input?.command ?? "", { cwd: event.cwd ?? process.cwd() });
    if (!why) process.exit(0);
    console.error(`Blocked: ${why} (.claude/hooks/closing-words.mjs)`);
    process.exit(2);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

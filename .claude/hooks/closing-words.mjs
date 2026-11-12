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
// messages. Tests: test/closing-words.test.ts.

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

const ESCAPES = { n: "\n", t: "\t", r: "\r", a: "\x07", e: "\x1b" };

/**
 * A command's words as the shell splits them, with quotes and $'…' escapes
 * undone, and `;`, `&&`, `||`, `|`, `&`, `(`, `)` and line breaks as words of
 * their own; a backslash at a line's end continues it, and `#` starts a comment.
 * Enough for a gh call; heredocs and $(…) are left as text.
 */
export function shellWords(command) {
  const words = [];
  let word = null;
  const push = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'") {
      const end = command.indexOf("'", i + 1);
      word = (word ?? "") + command.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? command.length : end;
    } else if (c === "$" && command[i + 1] === "'") {
      let s = "";
      for (i += 2; i < command.length && command[i] !== "'"; i++) {
        if (command[i] !== "\\") s += command[i];
        else {
          const hex = /^x([0-9a-f]{1,2})/i.exec(command.slice(i + 1));
          if (hex) {
            s += String.fromCharCode(parseInt(hex[1], 16));
            i += hex[0].length;
          } else {
            const e = command[++i];
            s += ESCAPES[e] ?? e;
          }
        }
      }
      word = (word ?? "") + s;
    } else if (c === '"') {
      let s = "";
      for (i++; i < command.length && command[i] !== '"'; i++)
        s += command[i] === "\\" && /["\\$`]/.test(command[i + 1]) ? command[++i] : command[i];
      word = (word ?? "") + s;
    } else if (c === "\\" && command[i + 1] === "\n") {
      i++; // a line continued
    } else if (c === "\\" && i + 1 < command.length) {
      word = (word ?? "") + command[++i];
    } else if (c === "#" && word === null) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++; // a comment
    } else if (/[;&|\n()]/.test(c)) {
      push();
      const pair = command.slice(i, i + 2);
      if (pair === "&&" || pair === "||") {
        words.push(pair);
        i++;
      } else words.push(c);
    } else if (/\s/.test(c)) push();
    else word = (word ?? "") + c;
  }
  push();
  return words;
}

const SEPARATOR = /^(;|&&|\|\||\||&|\n|\(|\))$/;
// Words after which a command starts: shell keywords, and commands that run another.
const LEADS = /^(then|else|do|!|\(|\{|time|timeout|\d+[smh]?|env|command|exec|nohup|xargs)$/;
// gh pr merge's options that take a value, so their value isn't taken for the PR.
const MESSAGE = new Set(["-t", "--subject", "-b", "--body", "-F", "--body-file"]);
const VALUED = new Set(["--match-head-commit", "-A", "--author-email", "-R", "--repo"]);

/**
 * Every `gh … pr merge` in a command: the PR it names ("" for the branch's
 * own), its repo, and its own squash subject and body, if given.
 */
export function mergesIn(
  command,
  { cwd = process.cwd(), read = (p) => readFileSync(p, "utf8") } = {},
) {
  const words = shellWords(command);
  const merges = [];
  let dir = cwd;
  for (let i = 0; i < words.length; i++) {
    const before = words[i - 1] ?? ";";
    const starts = SEPARATOR.test(before) || LEADS.test(before) || /^\w+=/.test(before);
    // A `cd` before the merge moves where its PR is looked up.
    if (words[i] === "cd" && starts && words[i + 1]) dir = resolve(dir, words[i + 1]);
    // gh as a command: first, after a separator, a shell keyword or a wrapper.
    if (words[i] !== "gh" || !starts) continue;
    let j = i + 1;
    let repo = "";
    for (; /^-/.test(words[j] ?? ""); j++) {
      if (words[j] === "-R" || words[j] === "--repo") repo = words[++j] ?? "";
      else if (words[j].startsWith("--repo=")) repo = words[j].slice(7);
    }
    if (words[j] !== "pr" || words[j + 1] !== "merge") continue;
    const merge = { pr: "", repo, subject: null, body: null, squash: false, cwd: dir };
    for (j += 2; j < words.length && !SEPARATOR.test(words[j]); j++) {
      // --flag=value, or a short flag with its value attached (-b"text", -Ffile).
      const word = words[j];
      const short = /^-[btFRA]./.test(word);
      const eq = short ? 2 : word.startsWith("--") ? word.indexOf("=") : -1;
      const flag = eq < 0 ? word : word.slice(0, eq);
      const attached = short ? word.slice(word[2] === "=" ? 3 : 2) : word.slice(eq + 1);
      const value = () => (eq < 0 ? (words[++j] ?? "") : attached);
      if (flag === "-s" || flag === "--squash") merge.squash = true;
      if (MESSAGE.has(flag)) {
        const v = value();
        if (flag === "-t" || flag === "--subject") merge.subject = v;
        else if (flag === "-b" || flag === "--body") merge.body = v;
        else {
          // "-": the body comes on stdin, as a heredoc here.
          const heredoc = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*(?:\n|$)/.exec(command);
          try {
            merge.body = v === "-" ? (heredoc?.[3] ?? null) : read(resolve(dir, v));
          } catch {
            merge.body = null; // unreadable: the commits are checked instead
          }
        }
      } else if (VALUED.has(flag)) {
        const v = value();
        if (flag === "-R" || flag === "--repo") merge.repo = v;
      } else if (!flag.startsWith("-") && !merge.pr && flag !== ")" && flag !== "}")
        merge.pr = flag;
    }
    merges.push(merge);
  }
  return merges;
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
 * For each merge in a command, the text it would leave for GitHub to act on:
 * the PR's title and body and the squash commit's subject and body. Null for
 * a merge whose PR couldn't be read.
 */
export function landing(command, { cwd = process.cwd(), read, github = fromGitHub } = {}) {
  return mergesIn(command, { cwd, read }).map((m) => {
    const pr = github(m.pr, m.repo, m.cwd);
    if (!pr) return null;
    // A squash writes one commit, from --subject/--body or the PR and its
    // commits; a merge or rebase also lands every commit as it is.
    const commits = pr.commits.join("\n\n");
    const squashed = m.squash ? (m.body ?? commits) : [m.body ?? "", commits].join("\n\n");
    return [pr.title, pr.body, m.subject ?? pr.title, squashed].join("\n\n");
  });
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
    const texts = landing(event.tool_input?.command ?? "", { cwd: event.cwd ?? process.cwd() });
    if (texts.includes(null)) {
      console.error(
        "Blocked: couldn't read this PR's title, body and commits from GitHub to check them for closing phrases (.claude/hooks/closing-words.mjs). Run the merge again.",
      );
      process.exit(2);
    }
    const refs = [...new Set(texts.flatMap(strayCloses))];
    if (!refs.length) process.exit(0);
    console.error(
      `Blocked: merging would close ${refs.join(", ")}. GitHub acts on close, fix or resolve beside an issue number anywhere in a PR's title or body or its squash commit, even after "not" or mid-sentence; a closing phrase may only stand as a line of its own. Fix the PR's title or body with gh pr edit (a PR that is only part of an issue says "Progress on #N", docs/agents/greptile.md); for the branch's commit messages, give the merge a clean squash message with --body.`,
    );
    process.exit(2);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

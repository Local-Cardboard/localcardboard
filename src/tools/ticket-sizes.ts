// What merged tickets really came to, so a new ticket's estimate is looked up,
// not guessed (#353; plan #352). It only reads GitHub, through gh, so run it
// inside this repo's clone.
//
//   npm run ticket:sizes
//   npm run ticket:sizes --milestone "M13: Tighten the agent workflow"
//
// One row a merged PR, oldest PR first, as a Markdown table:
//   Ticket        the first issue its body closes ("Closes #316")
//   Estimate      the closed ticket's "Estimate:" line (the line that starts with
//                 the word, after a list dash; the word in a sentence doesn't count),
//                 up to its first comma or full stop ("110 source / about 260 with
//                 tests"); blank without one
//   First commit  lines the PR's first commit added: the builder's work before review
//   Source, Tests, Docs, All
//                 lines the PR added at merge, split by path: under test/ or with
//                 .test. in its name is tests, .md is docs, anything else source
// Only added lines count; a file's deletions don't. Eight PRs are read at once
// (#377: one at a time, the whole repo took over two and a half minutes).
//
// --milestone takes the milestone's whole title and limits the rows to PRs in it.
// npm takes --milestone as its own option and passes just the title on; the script
// sees that from npm's npm_config_milestone and reads the title as the milestone.
// After npm's `--` the flag reaches the script itself, which works too.
//
// Exit codes: 0 printed (or no merged PR to print), 2 a wrong argument, 4 GitHub
// couldn't be read (gh's own first line follows).

import { GithubError } from "./pr-check/github";
import { githubGetsAsync, mapAtMost } from "./pr-check/github-async";

const USAGE = 'Usage: npm run ticket:sizes [--milestone "<milestone title>"]';

/** How many PRs' rows are read from GitHub at once. */
const ROWS_AT_ONCE = 8;

/** A merged PR, as the list of them gives it. */
export type MergedPr = { number: number; milestone: string | null; body: string };

/** What ticket:sizes reads from GitHub. */
export type SizeReader = {
  /** Every merged PR in the repo. */
  mergedPullRequests(): Promise<MergedPr[]>;
  /** Lines the PR's first commit added. */
  firstCommitAdditions(pr: number): Promise<number>;
  /** Each file the PR changes at merge, with the lines it added. */
  fileAdditions(pr: number): Promise<{ path: string; additions: number }[]>;
  /** An issue's body; null when it has none. */
  issueBody(issue: number): Promise<string | null>;
};

export type TicketSizesDeps = {
  github: SizeReader;
  /** The environment npm ran the script in, for npm_config_milestone. */
  env: Record<string, string | undefined>;
  print: (line: string) => void;
};

/** ticket:sizes itself: reads GitHub, prints the table, returns the exit code. */
export async function runTicketSizes(args: string[], deps: TicketSizesDeps): Promise<number> {
  const milestone = milestoneArg(args, deps.env);
  if (milestone === false) {
    deps.print(USAGE);
    return 2;
  }
  try {
    const prs = (await deps.github.mergedPullRequests())
      .filter((pr) => milestone === null || pr.milestone === milestone)
      .sort((a, b) => a.number - b.number);
    if (prs.length === 0) {
      deps.print(milestone === null ? "No merged PR." : `No merged PR in ${milestone}.`);
      return 0;
    }
    deps.print("| Ticket | PR | Estimate | First commit | Source | Tests | Docs | All |");
    deps.print("| --- | --- | --- | --- | --- | --- | --- | --- |");
    // #377: each row's reads wait on GitHub, so eight rows are read at once.
    const rows = await mapAtMost(prs, ROWS_AT_ONCE, (pr) => row(pr, deps.github));
    for (const line of rows) deps.print(line);
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    deps.print(`Couldn't read GitHub: ${error.message}`);
    return 4;
  }
  return 0;
}

/** The milestone title asked for, null for every PR, false for a wrong argument. */
function milestoneArg(args: string[], env: TicketSizesDeps["env"]): string | null | false {
  // npm takes `--milestone=<title>` whole and passes nothing on.
  if (args.length === 0) {
    const fromNpm = env.npm_config_milestone;
    if (fromNpm === undefined) return null;
    return fromNpm === "" || fromNpm === "true" ? false : fromNpm;
  }
  if (args.length === 2 && args[0] === "--milestone" && args[1]) return args[1];
  if (args.length === 1 && env.npm_config_milestone === "true" && args[0]) return args[0];
  return false;
}

async function row(pr: MergedPr, github: SizeReader): Promise<string> {
  const ticket = closedIssue(pr.body);
  const body = ticket === null ? null : await github.issueBody(ticket);
  const estimate = body === null ? "" : estimateOf(body);
  const first = await github.firstCommitAdditions(pr.number);
  const split = { source: 0, tests: 0, docs: 0 };
  for (const file of await github.fileAdditions(pr.number))
    split[kind(file.path)] += file.additions;
  const all = split.source + split.tests + split.docs;
  const cells = [ticket === null ? "" : `#${ticket}`, `#${pr.number}`, estimate, first];
  const joined = [...cells, split.source, split.tests, split.docs, all].join(" | ");
  return `| ${joined} |`;
}

/** The first issue a closing phrase names in the PR's body. */
function closedIssue(body: string): number | null {
  const found =
    /\b(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved):?\s+#(\d+)/i.exec(body);
  return found ? Number(found[1]) : null;
}

/**
 * A ticket's "Estimate:" line, up to its first comma or full stop; blank without
 * one. #376: only a line that starts with the word (after a list dash) counts, not
 * the word in a sentence.
 */
function estimateOf(body: string): string {
  const line = /^[ \t]*(?:[-*][ \t]+)?Estimate:[ \t]*(.*)/m.exec(body);
  // A pipe in the text would start another column of the table.
  return line
    ? line[1]!
        .split(/,|\.(?:\s|$)/)[0]!
        .trim()
        .replaceAll("|", "\\|")
    : "";
}

function kind(path: string): "source" | "tests" | "docs" {
  if (path.startsWith("test/") || path.includes(".test.")) return "tests";
  return path.endsWith(".md") ? "docs" : "source";
}

/**
 * SizeReader over gh's REST calls, each a plain GET (githubGetsAsync). The first
 * commit's size is from its own commit page, which GitHub's list of a PR's
 * commits leaves out.
 */
export function githubSizeReader(): SizeReader {
  const { get, getAll } = githubGetsAsync();
  return {
    async mergedPullRequests() {
      return (await getAll<GhPull>("pulls?state=closed"))
        .filter((pr) => pr.merged_at !== null)
        .map((pr) => ({
          number: pr.number,
          milestone: pr.milestone?.title ?? null,
          body: pr.body ?? "",
        }));
    },
    async firstCommitAdditions(pr) {
      const [first] = await getAll<{ sha: string }>(`pulls/${pr}/commits`);
      if (!first) return 0;
      return (await get<{ stats: { additions: number } }>(`commits/${first.sha}`)).stats.additions;
    },
    async fileAdditions(pr) {
      return (await getAll<{ filename: string; additions: number }>(`pulls/${pr}/files`)).map(
        (file) => ({
          path: file.filename,
          additions: file.additions,
        }),
      );
    },
    async issueBody(issue) {
      try {
        return (await get<{ body: string | null }>(`issues/${issue}`)).body;
      } catch (error) {
        if (error instanceof GithubError && error.notFound) return null;
        throw error;
      }
    },
  };
}

type GhPull = {
  number: number;
  merged_at: string | null;
  milestone: { title: string } | null;
  body: string | null;
};

if (process.argv[1]?.endsWith("ticket-sizes.ts")) {
  process.exitCode = await runTicketSizes(process.argv.slice(2), {
    github: githubSizeReader(),
    env: process.env,
    print: (line) => console.log(line),
  });
}

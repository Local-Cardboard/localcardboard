import type {
  CheckRun,
  MainChanges,
  OpenPr,
  PrComment,
  PrMerger,
  PrReader,
  PrState,
  PrWording,
} from "@/tools/pr-check/types";
import { runPrReady } from "@/tools/pr-ready";
import { runPrMerge } from "@/tools/pr-merge"; // #319
import { GithubError } from "@/tools/pr-check/github";
import type { Condition } from "@/tools/pr-check/types";
import type { LocalGit, Worktree } from "@/tools/pr-check/tidy"; // #321

// A stand-in for GitHub and git, for pr:ready's tests: the facts about one PR in,
// each call it was asked recorded.
export const LAST_COMMIT = "43d59a8d7a1d0cd807da370ae58152fdbe0d72c6";
export const PUSHED_AT = new Date("2026-11-12T17:14:09Z");
export const COMMITTED_AT = new Date("2026-11-12T17:13:40Z"); // #348
export const NOW = new Date("2026-11-12T17:20:00Z");
export const HEAD_BRANCH = "m13-319-pr-merge"; // #321

export type Facts = {
  lastCommit?: string;
  /** open unless given; null when there is no PR with that number. */
  state?: PrState | null;
  /** Every read fails with this, as gh does when GitHub can't be reached. */
  failing?: string;
  checkRuns?: CheckRun[];
  pushedAt?: Date | null;

  // #317. Unless a test says otherwise the PR changes one Markdown file (a doc
  // PR, which needs no review of ours), has no comments, and main hasn't moved.
  changedFiles?: string[];
  /** The PR's conversation: our review records, Greptile's summary. */
  comments?: PrComment[];
  mainChanged?: MainChanges;

  // Outside reviewers (#331).
  /** The PR's commits, oldest first; just the last commit unless given. */
  commits?: string[];
  /** Check runs on the PR's earlier commits; the last one's are `checkRuns`. */
  checkRunsOn?: Record<string, CheckRun[]>;
  reviewComments?: PrComment[];

  // #318. Unless a test says otherwise the PR has no labels and no open PR holds
  // a question for Ronny.
  labels?: string[];
  openPrs?: OpenPr[];

  // #319. Unless a test says otherwise the wording has no closing words off a line
  // of their own.
  wording?: PrWording;

  /** #348: the last commit's committer date; COMMITTED_AT unless given. */
  committedAt?: Date | null;

  /** #321: the PR's head branch; HEAD_BRANCH unless given. */
  branch?: string;

  /** #377 (A2): the files changed between two commits, keyed `<base>...<head>`. */
  changedBetween?: Record<string, string[]>;

  // #377: the size line. Without `files` its read fails, so a test that doesn't
  // give them prints the verdict alone.
  /** Each file the PR changes, with the lines it added. */
  files?: { path: string; additions: number }[];
  /** Issue bodies by number; an issue not here has none. */
  tickets?: Record<number, string>;
};

// #319
export const WORDING: PrWording = {
  title: "pr:merge checks a PR, then merges it",
  body: "Closes #319\n\n## Summary\n\nOne command merges a ready PR.",
  commits: [{ message: "npm run pr:merge merges a ready PR (#319)", parents: 1 }],
};

const OPUS = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

/**
 * Merged PR #340's title and commits, as `gh api .../pulls/340/commits` gave them
 * (Nov 12, 2026): two merges of main, and bdf5f80, two parents with a subject of
 * its own.
 */
export const PR_340: Omit<PrWording, "body"> = {
  title:
    "pr:ready waits until each outside reviewer has read the PR and every finding has our reply (#331)",
  commits: [
    {
      message:
        "pr:ready waits until each outside reviewer has read the PR and every finding of theirs " +
        `has a reply from us (#331)\n\n${OPUS}`,
      parents: 1,
    },
    {
      message:
        "pr:ready waits while an outside review of the last commit is still running, and drops " +
        `a Greptile review of a commit no longer in the PR (#331)\n\n${OPUS}`,
      parents: 1,
    },
    {
      message: "Merge remote-tracking branch 'origin/main' into m13-331-pr-ready-reviewers",
      parents: 2,
    },
    {
      message:
        "pr:ready lets an older review of ours stand once an outside reviewer has read the PR's " +
        "last commit (#331)\n\nTakes main's #317 in: our-review's outside-reviewer read now " +
        "comes from\nreviewers.ts, and the PR's conversation is one read, comments(), " +
        `carrying\nwhat both tickets need.\n\n${OPUS}`,
      parents: 2,
    },
    {
      message:
        "Merge main into m13-331-pr-ready-reviewers\n\nBoth tickets' reads and conditions are " +
        "kept; #318's questions check takes our\nlogin from reviewers.ts, where #331 put it." +
        "\n\nCo-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>",
      parents: 2,
    },
  ],
};

/** A comment on the PR's conversation, its other fields filled in. */
export function prComment(
  author: string,
  body: string,
  fields: Partial<PrComment> = {},
): PrComment {
  return {
    id: 1,
    author,
    body,
    createdAt: "2026-11-12T17:16:30Z",
    url: "https://github.com/Local-Cardboard/localcardboard/pull/329#issuecomment-1",
    inReplyTo: null,
    ...fields,
  };
}

export function standIn(facts: Facts = {}): PrReader & { asked: string[] } {
  const asked: string[] = [];
  const commit = facts.lastCommit ?? LAST_COMMIT;
  const onCommit = (sha: string) => {
    if (facts.failing) throw new GithubError(facts.failing, false);
    if (sha !== commit) throw new Error(`asked about ${sha}, not the last commit ${commit}`);
  };
  return {
    asked,
    async pullRequest(pr) {
      asked.push(`pullRequest ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      if (facts.state === null) return null;
      return { commit, state: facts.state ?? "open", branch: facts.branch ?? HEAD_BRANCH };
    },
    async checkRuns(sha) {
      asked.push(`checkRuns ${sha}`);
      if (!facts.failing && sha !== commit && facts.commits?.includes(sha))
        return facts.checkRunsOn?.[sha] ?? [];
      onCommit(sha);
      return facts.checkRuns ?? [];
    },
    async pushedAt(sha) {
      asked.push(`pushedAt ${sha}`);
      onCommit(sha);
      return facts.pushedAt === undefined ? PUSHED_AT : facts.pushedAt;
    },

    // #317
    async changedFiles(pr) {
      asked.push(`changedFiles ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.changedFiles ?? ["docs/agents/pull-requests.md"];
    },
    async comments(pr) {
      asked.push(`comments ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.comments ?? [];
    },
    async mainChangedSince(sha) {
      asked.push(`mainChangedSince ${sha}`);
      onCommit(sha);
      return facts.mainChanged ?? { files: [], complete: true };
    },

    // Outside reviewers (#331).
    async commits(pr) {
      asked.push(`commits ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.commits ?? [commit];
    },
    async reviewComments(pr) {
      asked.push(`reviewComments ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.reviewComments ?? [];
    },

    // #318
    async labels(pr) {
      asked.push(`labels ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.labels ?? [];
    },
    async openPullRequests() {
      asked.push("openPullRequests");
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.openPrs ?? [];
    },

    // #348
    async committedAt(sha) {
      asked.push(`committedAt ${sha}`);
      onCommit(sha);
      return facts.committedAt === undefined ? COMMITTED_AT : facts.committedAt;
    },

    // #319
    async wording(pr) {
      asked.push(`wording ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.wording ?? WORDING;
    },

    // #377 (A2)
    async changedBetween(base, head) {
      asked.push(`changedBetween ${base}...${head}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.changedBetween?.[`${base}...${head}`] ?? [];
    },

    // #377
    async fileAdditions(pr) {
      asked.push(`fileAdditions ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      if (!facts.files) throw new GithubError("no files in this test's facts", false);
      return facts.files;
    },
    async issueBody(issue) {
      asked.push(`issueBody ${issue}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.tickets?.[issue] ?? null;
    },
  };
}

/** Runs pr:ready as the command would, and returns its exit code and what it printed. */
export async function ranPrReady(
  args: string[],
  github: PrReader,
  options: { now?: Date; conditions?: Condition[] } = {},
) {
  const lines: string[] = [];
  const code = await runPrReady(args, {
    github,
    now: options.now ?? NOW,
    print: (line) => lines.push(line),
    ...(options.conditions && { conditions: options.conditions }),
  });
  return { code, printed: lines.join("\n") };
}

// #319: pr:merge.
/**
 * A stand-in for the merge: records each one asked for, and refuses it as GitHub
 * does when `head` (the PR's last commit by then) isn't the commit named.
 */
export function mergerStandIn(
  head = LAST_COMMIT,
): PrMerger & { merged: unknown[]; edited: unknown[] } {
  const merged: unknown[] = [];
  const edited: unknown[] = []; // #320: each body written
  return {
    merged,
    edited,
    async editBody(pr, body) {
      edited.push({ pr, body });
    },
    async merge(pr, squash) {
      if (squash.commit !== head)
        throw new GithubError(
          "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)",
          false,
        );
      merged.push({ pr, ...squash });
    },
  };
}

/** Runs pr:merge as the command would, and returns its exit code and what it printed. */
export async function ranPrMerge(
  args: string[],
  github: PrReader,
  merger: PrMerger,
  options: { now?: Date; conditions?: Condition[]; npmTook?: string[]; git?: LocalGit } = {},
) {
  const lines: string[] = [];
  const code = await runPrMerge(args, {
    github,
    merger,
    git: options.git ?? gitStandIn(), // #321
    now: options.now ?? NOW,
    print: (line) => lines.push(line),
    ...(options.conditions && { conditions: options.conditions }),
    ...(options.npmTook && { npmTook: options.npmTook }), // #320
  });
  return { code, printed: lines.join("\n") };
}

// #321: the tidy after a merge.
export const MAIN_CHECKOUT = "/home/lcb-claude/localcardboard";

/**
 * A stand-in for git and the folders: worktrees (the main checkout on main first,
 * unless given), the folders with uncommitted changes, and each local branch's
 * last commit, with the commits each one's history holds (a commit holds itself).
 * Every change asked for is recorded, and done to these facts.
 */
export function gitStandIn(
  facts: {
    cwd?: string;
    worktrees?: Worktree[];
    dirty?: string[];
    branches?: Record<string, string>;
    history?: Record<string, string[]>;
    /** #377 (A4): the reinstall of the shared git hook fails with this. */
    hookFails?: string;
  } = {},
): LocalGit & { changed: string[] } {
  const changed: string[] = [];
  const worktrees = [{ path: MAIN_CHECKOUT, branch: "main" }, ...(facts.worktrees ?? [])];
  const branches = { ...facts.branches };
  return {
    changed,
    cwd: facts.cwd ?? MAIN_CHECKOUT,
    worktrees: () => [...worktrees],
    dirty: (path) => facts.dirty?.includes(path) ?? false,
    removeWorktree(path) {
      changed.push(`remove ${path}`);
      worktrees.splice(
        worktrees.findIndex((w) => w.path === path),
        1,
      );
    },
    branchTip: (name) => branches[name] ?? null,
    contains: (commit, ancestor) =>
      commit === ancestor || (facts.history?.[commit] ?? []).includes(ancestor),
    deleteBranch(name) {
      if (worktrees.some((w) => w.branch === name))
        throw Object.assign(new Error("Command failed: git branch -D"), {
          stderr: `error: cannot delete branch '${name}' used by worktree`,
        });
      changed.push(`delete ${name}`);
      delete branches[name];
    },
    // #377 (A4)
    reinstallHook() {
      if (facts.hookFails)
        throw Object.assign(new Error("Command failed: npx simple-git-hooks"), {
          stderr: `${facts.hookFails}\n`,
        });
      changed.push(`reinstall hook in ${worktrees[0]!.path}`);
      return worktrees[0]!.path;
    },
  };
}

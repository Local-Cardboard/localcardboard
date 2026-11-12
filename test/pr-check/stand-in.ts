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

// A stand-in for GitHub and git, for pr:ready's tests: the facts about one PR in,
// each call it was asked recorded.
export const LAST_COMMIT = "43d59a8d7a1d0cd807da370ae58152fdbe0d72c6";
export const PUSHED_AT = new Date("2026-11-12T17:14:09Z");
export const NOW = new Date("2026-11-12T17:20:00Z");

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
};

// #319
export const WORDING: PrWording = {
  title: "pr:merge checks a PR, then merges it",
  body: "Closes #319\n\n## Summary\n\nOne command merges a ready PR.",
  commits: [{ subject: "npm run pr:merge merges a ready PR (#319)", merge: false }],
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
      return { commit, state: facts.state ?? "open" };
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
      return facts.changedFiles ?? ["docs/agents/greptile.md"];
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

    // #319
    async wording(pr) {
      asked.push(`wording ${pr}`);
      if (facts.failing) throw new GithubError(facts.failing, false);
      return facts.wording ?? WORDING;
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
export function mergerStandIn(head = LAST_COMMIT): PrMerger & { merged: unknown[] } {
  const merged: unknown[] = [];
  return {
    merged,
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
  options: { now?: Date; conditions?: Condition[] } = {},
) {
  const lines: string[] = [];
  const code = await runPrMerge(args, {
    github,
    merger,
    now: options.now ?? NOW,
    print: (line) => lines.push(line),
    ...(options.conditions && { conditions: options.conditions }),
  });
  return { code, printed: lines.join("\n") };
}

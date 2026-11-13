// What the PR check reads, and what one of its conditions looks like. The check
// only reads: PrReader has no call that changes anything on GitHub or in git.
// pr:merge (#319) adds its writing calls in an interface of its own.

/** One check run on a commit, as GitHub reports it. */
export type CheckRun = {
  name: string;
  /** The GitHub App that ran it, by slug: github-actions, coderabbitai. */
  app: string;
  /** queued, in_progress or completed (and GitHub's rarer waiting states). */
  status: string;
  /** success, failure, cancelled, skipped and so on; null until completed. */
  conclusion: string | null;
  startedAt: string | null;
  /** The check's output title: "Finished", "Review failed" (#331). */
  title?: string | null;
};

/** A comment on a PR: in its conversation, or on a line in a review thread (#331). */
export type PrComment = {
  id: number;
  /** GitHub login: lcb-claude[bot], greptile-apps[bot], coderabbitai[bot]. */
  author: string;
  body: string;
  createdAt: string;
  url: string;
  /** A review-thread reply: the thread's first comment. null otherwise. */
  inReplyTo: number | null;
};

export type PrState = "open" | "closed" | "merged";

/** The facts about a PR the check asks for, each a question GitHub or git answers. */
export type PrReader = {
  /**
   * The PR's last commit, the one everything is checked against, and whether it
   * is open; null when there is no PR with that number. #321: and its head branch,
   * by name, for the tidy after a merge.
   */
  pullRequest(pr: number): Promise<{ commit: string; state: PrState; branch: string } | null>;
  /** The check runs on that commit. */
  checkRuns(commit: string): Promise<CheckRun[]>;
  /** When that commit reached GitHub, or null when GitHub hasn't said. */
  pushedAt(commit: string): Promise<Date | null>;

  // #317: a ticket PR or a doc PR, our own review, and a PR behind main.
  /** Every file the PR changes, by path, a renamed file under its old and new names. */
  changedFiles(pr: number): Promise<string[]>;
  /**
   * The comments on the PR's conversation (not those on lines), oldest first:
   * our review records, and Greptile's summary.
   */
  comments(pr: number): Promise<PrComment[]>;
  /** The files `main` has changed since this commit's branch last took it in. */
  mainChangedSince(commit: string): Promise<MainChanges>;

  // Outside reviewers (#331).
  /** The PR's commits, oldest first. */
  commits(pr: number): Promise<string[]>;
  /** The comments in the PR's review threads, replies included. */
  reviewComments(pr: number): Promise<PrComment[]>;

  // #318: Ronny's ok, and his open questions.
  /** The PR's labels, by name. */
  labels(pr: number): Promise<string[]>;
  /** Every open PR in the repo, whoever wrote it. */
  openPullRequests(): Promise<OpenPr[]>;

  // #348: a re-check asked for and not yet read.
  /**
   * The commit's committer date, or null when GitHub hasn't said. A commit is
   * pushed after it is made, so this is never later than its push.
   */
  committedAt(commit: string): Promise<Date | null>;

  // #319: closing words, and the squash message.
  /** The PR's title and body, and its commits' messages, oldest first. */
  wording(pr: number): Promise<PrWording>;

  // #377 (A2): what changed since Sol's last read.
  /** The files changed from `base` to `head`, under old and new names alike. */
  changedBetween(base: string, head: string): Promise<string[]>;

  // #377: pr:ready's size line.
  /** Each file the PR changes, with the lines it added. */
  fileAdditions(pr: number): Promise<{ path: string; additions: number }[]>;
  /** An issue's body; null when it has none or there is no such issue. */
  issueBody(issue: number): Promise<string | null>;
};

// #317: what changedFiles and mainChangedSince answer.

/**
 * The files `main` changed since the merge base, under old and new names alike.
 * GitHub lists at most 300; `complete` is false when it may have left some out.
 */
export type MainChanges = { files: string[]; complete: boolean };

// #318: what openPullRequests answers.
/** An open PR: its number, who wrote it, by login, and its body. */
export type OpenPr = { number: number; author: string; body: string };

// #319: what wording answers.
/** A PR's title and body, and each commit's whole message and how many parents it has. */
export type PrWording = {
  title: string;
  body: string;
  commits: { message: string; parents: number }[];
};

/**
 * #319: the calls pr:merge makes that change anything, kept apart from PrReader.
 * Each throws GithubError when GitHub refuses.
 */
export type PrMerger = {
  /**
   * A squash of the PR, refused by GitHub unless `commit` is still the PR's last
   * commit. GitHub deletes the branch on its side (#321).
   */
  merge(pr: number, squash: { commit: string; subject: string; body: string }): Promise<void>;
  /** #320: replaces the PR's body, for the line a flag adds before the merge. */
  editBody(pr: number, body: string): Promise<void>;
};

/** What a condition is given: the PR, its last commit, the time, and the reader. */
export type Subject = {
  pr: number;
  commit: string;
  now: Date;
  github: PrReader;
};

/**
 * One thing a merge needs. `waits` returns what the PR still waits for, one line
 * each, or nothing once the condition is met.
 */
export type Condition = {
  name: string;
  waits(subject: Subject): Promise<string[]>;
};

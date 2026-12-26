// One tool call the agent made, with what came back.
export type Call = {
  name: string;
  input: Record<string, unknown>;
  result: string;
  isError: boolean;
  // What the job it left in the background had printed by the time it ended.
  jobOutput?: string;
  // The reply it led up to, from 0.
  turn: number;
  // Set when a subagent made it.
  parent: string | null;
};

export type Trace = {
  calls: Call[];
  // What the maintainer typed.
  turns?: string[];
  // Every message the agent ended a turn with: one per user turn, then one per wake-up.
  replies: string[];
  // The commits and edits the agent left in its copy of the repository.
  diff: string;
  // Subjects of the commits it made, newest first.
  commits: string[];
  // What each of the case's probes printed, by name.
  probes: Record<string, { code: number | null; output: string }>;
  costUsd: number;
  modelTurns: number;
  seconds: number;
  // Why the run ended early, if it did.
  stopped: string | null;
};

type Verdict = boolean | { pass: boolean; why: string };

// Read from the trace by code. Prefer these to a judge.
// `needsAgent` marks one that reads the calls or replies, so `prove` leaves it out.
export type Check = {
  name: string;
  weight?: number;
  needsAgent?: boolean;
  test: (trace: Trace) => Verdict;
};

// Answered yes or no by a model that sees the trace but not which setup made it.
export type JudgeItem = {
  name: string;
  weight?: number;
  question: string;
  // Asks how many of these meet the question, and scores the share, where one yes or no would
  // hide progress.
  countOf?: string;
};

export type Reply = {
  // Used when the call's input, as JSON, contains this text. Without it, always.
  when?: string;
  reply: unknown;
  error?: boolean;
};

// Canned replies by server, then tool. The first match answers.
export type Replies = Record<string, Record<string, Reply[]>>;

// Bash run once the agent is done, in a copy of what it left, with `files` written over it.
// $TESTS lists the test files the agent added or changed.
export type Probe = { run: string; files?: Record<string, string>; timeoutSeconds?: number };

export type Case = {
  id: string;
  // Never read its runs while changing the setup. It shows whether a fix works beyond the
  // cases it was written for.
  heldOut?: boolean;
  // What goes wrong, in one sentence.
  failure: string;
  // How often it happened in real sessions, with dates but no names or thread links.
  seen: string;
  // What the session still knows of its first few hundred calls, as after Claude Code compacts it.
  // Many failures only show up there.
  summary?: string;
  // What the maintainer types, turn by turn. A function gets the sandbox's repository, for text
  // that comes from the setup under test.
  turns: string[] | ((repo: string) => string[]);
  // Each turn goes to an agent of its own, all at once, and their last replies are graded as one.
  sideBySide?: boolean;
  // Files to write over the repository before the agent starts.
  files?: Record<string, string>;
  // Stand-ins put first on PATH, by command name.
  bin?: Record<string, string>;
  // Bash run in the repository once it is on the case's branch.
  prepare?: string;
  branch?: string;
  // The commit on main the real work started from. The agent gets its code and history, with the
  // setup under test on top. `prepare` takes out anything in the setup that gives the answer away.
  base?: string;
  probes?: Record<string, Probe>;
  // The commit whose mistake a review caught, and the one that fixed it, in full. `run.ts prove` expects
  // the probes' checks to fail on the first and pass on the second.
  // Commits outside main that the case needs, in full.
  commits?: string[];
  proof?: { bad: string; good: string };
  replies?: Replies;
  checks: Check[];
  judge?: JudgeItem[];
  // Keeps the session open after the last turn while background jobs run, as T3 does.
  untilJobsEnd?: boolean;
  maxTurns?: number;
  timeoutSeconds?: number;
};

export type Grade = {
  name: string;
  weight: number;
  pass: boolean;
  // From 0 to 1. Only a counted judge question gives anything between.
  score: number;
  why: string;
  by: "code" | "judge";
};

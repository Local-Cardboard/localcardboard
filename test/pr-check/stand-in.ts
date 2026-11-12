import type { CheckRun, PrReader } from "@/tools/pr-check/types";
import { runPrReady } from "@/tools/pr-ready";
import type { Condition } from "@/tools/pr-check/types";

// A stand-in for GitHub and git, for pr:ready's tests: the facts about one PR in,
// each call it was asked recorded.
export const LAST_COMMIT = "43d59a8d7a1d0cd807da370ae58152fdbe0d72c6";
export const PUSHED_AT = new Date("2026-11-12T17:14:09Z");
export const NOW = new Date("2026-11-12T17:20:00Z");

export type Facts = {
  lastCommit?: string;
  checkRuns?: CheckRun[];
  pushedAt?: Date | null;
};

export function standIn(facts: Facts = {}): PrReader & { asked: string[] } {
  const asked: string[] = [];
  const commit = facts.lastCommit ?? LAST_COMMIT;
  const onCommit = (sha: string) => {
    if (sha !== commit) throw new Error(`asked about ${sha}, not the last commit ${commit}`);
  };
  return {
    asked,
    async lastCommit(pr) {
      asked.push(`lastCommit ${pr}`);
      return commit;
    },
    async checkRuns(sha) {
      asked.push(`checkRuns ${sha}`);
      onCommit(sha);
      return facts.checkRuns ?? [];
    },
    async pushedAt(sha) {
      asked.push(`pushedAt ${sha}`);
      onCommit(sha);
      return facts.pushedAt === undefined ? PUSHED_AT : facts.pushedAt;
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

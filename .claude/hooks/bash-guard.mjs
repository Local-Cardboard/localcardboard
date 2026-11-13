#!/usr/bin/env node
// PreToolUse hook for Bash (.claude/settings.json): stops a command that breaks a
// written rule and says, in one line on stderr, what to run instead (exit 2).
// It looks at the commands of the call only, not at text the call carries in
// quotes or a heredoc, so a commit message that names a command goes through.
// Each rule is a row: `stops` is tested against every command of the call, or,
// for a row with `in: "pipelines"`, every pipeline (a rule about what is piped
// into what); a row with `stopsCall` is given the call's commands all at once.
// `VAR=x` in front of a command is kept, so a row reads it at the start.
import { commandsOf, pipelinesOf, readCall } from "./call.mjs";

// `VAR=x ` settings in front of a command.
const settings = String.raw`(?:\w+=\S*\s+)*`;

// `gh `, with the repository named first or not (`gh -R owner/repo pr create`).
const gh = String.raw`gh\s+(?:(?:-R|--repo)[=\s]\s*\S+\s+)?`;

const rules = [
  {
    // docs/agents/issue-tracker.md, "Read an issue": --comments alone prints
    // nothing for an issue with none, and a bare view cut with head hid a blocker.
    stops: new RegExp(String.raw`^${settings}${gh}issue\s+view\b(?!.*\s--json\b)`, "s"),
    say: "Read an issue with: gh issue view <n> --json number,title,body,labels,comments,milestone,parent,blockedBy,blocking",
  },
  {
    // docs/agents/issue-tracker.md, "Milestones": every PR belongs to one, but
    // repo-wide upkeep belongs to none and goes through with LCB_NO_MILESTONE=1.
    stops: new RegExp(
      String.raw`^(?!${settings}LCB_NO_MILESTONE=1\s)${settings}${gh}pr\s+create\b(?!.*\s(--milestone|-m)(=|\s|$))`,
      "s",
    ),
    say: 'Open a PR with its milestone: gh pr create --milestone "<milestone>" …; repo-wide upkeep with none: LCB_NO_MILESTONE=1 gh pr create …',
  },
  {
    // docs/agents/pull-requests.md, "Run the PR commands bare": -s hides a
    // script that isn't there, and a pipe into tail cuts the verdict off.
    stops: new RegExp(
      String.raw`^${settings}npm\b(?=.*\s(-s|--silent)(\s|$))(?=.*\srun\s.*\bpr:)` +
        String.raw`|^${settings}npm\s+run\s+pr:(ready|findings|reply|body|merge)\b.*\|&?\s*(tail|head|grep)\b`,
      "s",
    ),
    in: "pipelines",
    say: "Run the PR commands bare, as npm run pr:<name> <n>: no -s or --silent, and no pipe into tail, head or grep (docs/agents/pull-requests.md)",
  },
  {
    // CLAUDE.local.md, "Postgres details": tests reset the tables they touch, so
    // a DATABASE_URL naming localcardboard, set in front of a test command or
    // set or exported by a command before it, stops the call.
    stopsCall: (commands) => {
      const cardDatabase = /\bDATABASE_URL=postgres(ql)?:\/\/[^\s/]*\/localcardboard(?=[?\s]|$)/;
      const tests = new RegExp(
        String.raw`^${settings}(npm\s+(run\s+)?(-\S+\s+)*test|npx\s+vitest)\b`,
      );
      let setAhead = false;
      for (const command of commands) {
        // A value set in front of the test command is the one it gets.
        const own = /\bDATABASE_URL=/.test(command);
        if (tests.test(command) && (own ? cardDatabase.test(command) : setAhead)) return true;
        if (/^unset\s+(\S+\s+)*DATABASE_URL\b/.test(command)) setAhead = false;
        // `DATABASE_URL=x` or `export DATABASE_URL=x` alone, for the commands after it.
        const setting = /^(export\s+)?(\w+=\S*\s*)+$/.test(command);
        if (setting && /\bDATABASE_URL=/.test(command)) setAhead = cardDatabase.test(command);
      }
      return false;
    },
    say: "Tests reset the tables they touch: point DATABASE_URL at localcardboard_test or a throwaway database (createdb <worktree name>), never localcardboard",
  },
];

const call = await readCall();
const line = call.tool_input?.command;
const commands = commandsOf(line);
const pipelines = pipelinesOf(line);
for (const rule of rules) {
  const broken = rule.stopsCall
    ? rule.stopsCall(commands)
    : (rule.in === "pipelines" ? pipelines : commands).some((part) => rule.stops.test(part));
  if (broken) {
    process.stderr.write(rule.say + "\n");
    process.exit(2);
  }
}

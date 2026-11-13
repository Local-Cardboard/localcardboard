#!/usr/bin/env node
// PreToolUse hook for Bash (.claude/settings.json): stops a command that breaks a
// written rule and says, in one line on stderr, what to run instead (exit 2).
// It looks at the commands of the call only, not at text the call carries in
// quotes or a heredoc, so a commit message that names a command goes through.
// Each rule is a row: `stops` is tested against every command of the call.
import { commandsOf, readCall } from "./call.mjs";

const rules = [
  {
    // docs/agents/issue-tracker.md, "Read an issue": --comments alone prints
    // nothing for an issue with none, and a bare view cut with head hid a blocker.
    stops: /^gh\s+issue\s+view\b(?!.*\s--json\b)/s,
    say: "Read an issue with: gh issue view <n> --json number,title,body,labels,comments,milestone,parent,blockedBy,blocking",
  },
];

const call = await readCall();
for (const command of commandsOf(call.tool_input?.command)) {
  const broken = rules.find((rule) => rule.stops.test(command));
  if (broken) {
    process.stderr.write(broken.say + "\n");
    process.exit(2);
  }
}

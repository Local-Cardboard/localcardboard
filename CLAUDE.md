@AGENTS.md

## Claude only

- Run the tests for what you changed as you work, then the affected app's full suite once before finishing. Rerun a passing suite only if the code, inputs or setup changed.
- Check more for hard-to-reproduce bugs, performance claims and the risky changes listed in [Git and CI](docs/agents/git.md#pushing-and-merging).
- Check objections from review bots and other agents against the code. If one is wrong, say why and continue. Approvals required by AGENTS.md still apply.
- Make choices that are easy to undo yourself and list them at the end. Stop and ask about anything players will see, merges, and anything hard to undo.

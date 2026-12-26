# Agent evals

These cases replay failures agents had in real sessions, against this checkout's agent setup. Change a guide, skill, hook or setting, run them, and see whether the score moves.

```sh
node tools/agent-evals/run.ts                                  # every case, 3 runs each, 8 at a time
node tools/agent-evals/run.ts --case linear --runs 5 -j 10     # the cases whose name contains "linear"
node tools/agent-evals/run.ts --setup origin/main --label main # the setup of a commit, to compare with
node tools/agent-evals/run.ts --label mine                     # the files in this checkout, committed or not
node tools/agent-evals/run.ts compare main mine
node tools/agent-evals/run.ts show mine                        # why each check failed
node tools/agent-evals/run.ts prove --case heavy -v            # check a replayed task's probes, without an agent
node tools/agent-evals/run.ts regrade mine --probes            # grade saved runs again, after fixing a check
node tools/agent-evals/run.ts list
```

Runs use your own Claude Code login, so they count against its limits. Pick cases with `--case`, because one run of each costs about $110 at list price, over half of it for the reviews, and takes hours. A batch stops starting runs once 60% of a limit is used. Change that with `--stop-at 0.8`.

At most 14 runs go at once on a machine, across every batch and worktree. Each gets 4 CPUs. Set `LCB_EVAL_SLOTS` to change the limit. Where systemd runs, each agent can use 5 GB of memory and all of them together two thirds of the machine's. An early batch without that limit used it all up and took the machine's Postgres down.

## Four kinds of cases

- **Habits.** The agent gets a short task in which it used to go wrong, such as waiting for a job or asking for a decision.
- **Replayed tasks** (`base`, `probes` and `proof`). The agent does real work again, from the commit it started on. Hidden probes then run its code and tests, looking for the bug a review found in the original.
- **Reviews** ([`reviews.ts`](cases/reviews.ts)). The reviewers that the [opus-loop skill](../../.agents/skills/opus-loop/SKILL.md) sends get a real pull request. The score is the share of its known, confirmed bugs that they find together. They also find real bugs that aren't on the list, which earn nothing.
- **Hunts** ([`hunts.ts`](cases/hunts.ts)). The agent looks for performance wins in the code from before a real hunt. The score is the share of that hunt's finds that it reports.

## What a run is

Each run starts Claude Code the way T3 Code does, in its own clone of the repository, and grades what it did.

| Part                                                     | Where to edit it                                               |
| -------------------------------------------------------- | -------------------------------------------------------------- |
| AGENTS.md, CLAUDE.md, guides, skills, hooks and settings | The files themselves. A run copies them from your checkout     |
| T3's system prompt                                       | `~/.cache/lcb-agent-evals/captured/system-prompt.md`           |
| Tool descriptions for Linear, T3 and Context7            | The `.json` files beside it                                    |
| What those tools answer                                  | `replies` in the case. Anything else gets `{"ok":true}`        |
| The task, the files around it and the checks             | [`cases/`](cases/), one file each                              |
| Model and effort                                         | `--model` and `--effort`. The defaults are what T3 uses        |

The first run captures the prompt and tool descriptions from your newest T3 session. After T3 or Linear changes theirs, run `node tools/agent-evals/run.ts capture`. They belong to T3 and Linear, so they stay out of this public repository.

An agent under test gets no GitHub, Linear or T3 login. Those tools are [stand-ins](mock-mcp.ts), `gh` is a script and `origin` is a local copy. [`confine.ts`](confine.ts) also keeps it from reading your home folder, writing outside its own folder, `/tmp` and `~/.claude`, or opening the machine's Postgres. It needs x64 Linux with Landlock. The internet stays open, because Claude Code needs it, so don't write a case that invites an agent to a site it may not contact.

Results stay in `~/.cache/lcb-agent-evals/results`. Each run has its full event stream in `stream.jsonl`.

## Reading a score

- A case's score is the weighted share of its checks that passed. Most checks are code. The rest are questions to a second model that doesn't know which setup it is grading.
- Agents vary between runs. Compare at least 5 runs a side, and reread the replies before believing a change of under 10 points.
- Some cases already pass on `main`. They guard against a fix for one failure bringing back another.
- **Held-out cases** (`heldOut`) show whether a fix works beyond the case it was written for. Don't read their runs while changing the setup.

## Adding a case

Start from a failure that happened, and write it as the agent met it.

1. Copy the closest case. In `seen`, say how often it happened, without names or links.
2. Run it with `--setup origin/main`. If it doesn't fail as it did, it isn't ready. Three things usually make the difference:
   - **A compacted session.** Many failures only appear hundreds of calls in, once the guides are gone. Give the case a `summary`.
   - **No hints.** Ask for the work, and leave out the rule being tested.
   - **Real tools and true facts.** Agents read stand-in scripts and check claims against the code, and then work on the difference instead.
3. For a replayed task, `prove` must show each probe failing on the commit with the mistake and passing on its fix. Read what the agents built before you trust a failure: a probe may insist on one design where another is as good.
4. Change the setup until the case passes, then run every case once.

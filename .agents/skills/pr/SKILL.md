---
name: pr
description: "Use when preparing a PR, handling Greptile reviews or checking merge readiness."
metadata:
  credits:
    skill: show-me
    author: Dex Horthy
    organisation: Humanlayer
    url: "https://github.com/humanlayer/skills/blob/main/plugins/show-me/skills/show-me/SKILL.md"
---

## Choose a Greptile review

Inspect the full diff against the target branch. Record the choice and reason under Merge Danger. Reassess after pushes. Respect explicit maintainer tier choices. Stop and ask if labels conflict.

- **Base** is the default for isolated fixes, tests and routine refactors. No review label is needed.
- **Plus** (`greptile: plus`) covers consequential changes such as inventory accuracy, search behavior, migrations, shared contracts, production infrastructure or agent behavior. Consider consequences even for a one-line change. Never select Apex.
- **Skip** (`greptile: skip`) can be proposed for purely editorial changes. Only a maintainer can approve an exemption for the current head. A label alone, a docs title or a generic skipped status is insufficient.

Confirm spending approval covers the tier and rounds before triggering paid work. Without it, stay in draft. Base can open ready. For Plus or an approved skip, open a draft, apply and verify the single review label before marking ready. Leave area and type labels to automation. A later label change cannot undo a review. After a push, remove a stale skip and resolve any new tier or budget question before requesting review.

## Handle reviews alongside CI

1. **Check the current revision.** On start or resume, read the head SHA, CI and labels. An explicit maintainer exemption for this exact SHA goes to step 4. Otherwise count distinct Greptile runs across all PR heads and sessions using trusted review history. Let the native trigger start round one. Wait for pending requests. Stop and report incomplete history, an ambiguous result, a missing initial review or any unscored terminal result on this head, including skipped, cancelled or failed reviews.
2. **Decide whether to retry.** A verified 5/5 from the latest review on this SHA goes to step 4. Scores expire on push. If three rounds have run, stop. For a lower score, fix valid findings, run focused tests and push. If no justified fix remains, stop. At a stop, report scores, outstanding findings and the decision needed. Never lower the threshold or retry unchanged code.
3. **Request one review on a new head.** Immediately before posting, reread the head, live labels, review history and spending approval. Restart at step 1 if the SHA changed or a review exists or is pending for this head. Require fewer than three runs total and enough approved credits for the selected tier. Base requires neither Greptile label. Plus requires only `greptile: plus` among review labels. Stop and ask on any mismatch or uncertainty. Request a [manual review](https://www.greptile.com/docs/quickstart) by tagging `@greptileai` in a PR comment. If the request fails or its outcome is unknown, stop and report it. Otherwise return to step 1.
4. **Tie approval to the reviewed SHA.** Check required CI and inspect intervening main changes for overlapping behavior, contracts and migrations. If related changes require a refresh, update the branch, retest and restart at step 1. Otherwise obtain maintainer merge approval for the exact verified head. After approval, immediately before merging or queuing, recheck the head, CI and 5/5 or exemption. Pass the approved SHA as the merge operation’s expected head. If the tool cannot enforce it, stop. Any head change invalidates approval and exemption. Restart at step 1 and obtain fresh approval. Never enable auto-merge while review is outstanding.

## PR body

```markdown
## Summary

<diagram, diff-sketch, or tree>

## Evidence

- **Before:** <screenshot/output/failing test run>
  **After:** <screenshot/output/passing test run>

## Merge Danger

**Door:** <one-way or two-way>

<optional: description>

**Blast Radius:** <one-word description>

<optional: potential ramifications of merge>

**Greptile:** <Base, Plus or Skip and why. Note any pending approval.>
```

## Sections

Skip all preambles. Use the user's domain language from `GLOSSARY.md`.

### Summary

Pick the smallest view that makes the key point clear.

- Show logic or an algorithm as pseudocode:

```text
on(save)
  if content is unchanged
    return cached result
  write new content
  return fresh result
```

- Show runtime control flow as a call tree:

```text
submitForm
  createSession
    persistPrompt
    launchAgent
  navigateToSession
```

- Show UI structure as a component tree, including state and module boundaries that matter:

```text
<SessionPage> (apps/example/src/routes/session.tsx)
  useSessionEvents()
  <SessionToolbar>
    <RunSkillButton> (packages/ui)
```

- Show file responsibility or a broad refactor as a shallow file tree:

```text
src/
├── commands/       # parses user actions
├── sessions/       # owns session state
└── transport/      # sends API requests
```

- Show component interaction, control flow, or data flow with Mermaid:

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

- Use `diff` when the point is what changes and the surrounding shape already exists. Match the diff shape to the topic.

For a component change:

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

For a file-layout change:

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

For a call-tree or call-stack change:

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

For a state or control-flow change:

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

- Show the whole block when most of it is new, when omitted context would hide ownership or order, or when the user needs a copyable target shape:

```ts
function expandSkill(command: string): string {
  const skillName = command.slice(1);
  return `use the ${skillName} skill`;
}
```

#### Guidance

Place each visual next to the short text it supports. Keep only the calls, files, props, states, and boundaries needed to answer the user's current question or the options to resolve the current discussion point.

You may use one of these, you may use several, it is unlikely you will use all of them. Use your judgement and don't overwhelm the user.

If the PR is for a Linear issue, end with `Fixes LCB-n` if merging finishes it, or `Refs LCB-n` if work remains.

### Evidence

Concrete evidence that the change works. Show a before and after.

Screenshots are S-tier - when the environment is set up for it and the change is visual.

Execution-based evidence is A-tier. Test results, console output. Show the exact test that now fails and passes, using pseudocode.

### Merge Danger

Describe whether it's a one-way or two-way door. You can walk back through two-way doors, but not one-way doors. A PR that is cheap to roll back is lower risk. Changes that involve destructive actions or hard-to-reverse decisions are one-way doors.

The blast radius is the potential impact or scope of the changes introduced by this PR. Consider all possibilities. Examples are layout shift, breakages for consumers, mobile responsiveness, etc.

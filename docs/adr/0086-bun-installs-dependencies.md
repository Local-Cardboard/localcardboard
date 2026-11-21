---
status: accepted
date: Nov 19, 2026
---

# Bun installs the dependencies; Node runs everything

Bun installs `node_modules`, here and in CI, from `bun.lock` with `bun install --frozen-lockfile`. Node stays the runtime: every `package.json` script, Vitest, Next.js, `tsx` and the imports run on Node, through `npm run` and `npx` as before, except the type check, which `npm run typecheck` runs with Bun's checker (decision 16). The Bun version is pinned once, in `package.json`'s `packageManager`, and CI reads it from there. `bunfig.toml` writes exact versions (what `.npmrc`'s `save-exact` did), and `trustedDependencies: []` lets no dependency run an install script (what `allowScripts` did). This replaces decision 10.

**Why:** Ronny approved it on Nov 19, 2026, for disk and install time on the home server, where every agent worktree installs its own `node_modules`.

- Disk: an npm tree is about 745 MB, and 58 worktrees held 42 GB of them. Bun hard-links each file from one cache (`~/.bun/install/cache`, on the same file system as the worktrees), so a worktree's tree adds 12 MB: `du` counts 742 MB alone and 12 MB when counted after the cache, and none of its 30,029 files has a link count of 1.
- Time: `npm ci` took 7 s. `bun install --frozen-lockfile` took 0.18 s with a warm cache and about 4 s with an empty one.
- Same packages: the tree Bun installs from `bun.lock` holds the same 409 `name@version` packages as npm's, laid out differently, and all 1,144 dependency lookups resolve to the same versions in both. Lint, typecheck, every test on Postgres and `next build` pass on it.
- Two installs started at the same moment in two copies sharing one cache both finished with every file correct, five times with an empty cache and once with a full one.
- CI's "Install dependencies" step had a median of 10 s over 12 runs before the change.

The costs:

- A second tool. Bun must be installed wherever dependencies are, here, in CI (`oven-sh/setup-bun`) and on the production server when it is built.
- Files in `node_modules` are shared. They are hard links into Bun's cache, so editing one in place changes it in the cache and in every worktree's tree. Patch a dependency through the lockfile, never by editing `node_modules`.
- GitHub reads `package-lock.json`, not `bun.lock`. Dependabot raised its alerts from `package-lock.json`, and it lists Bun as supported for version updates but not for security updates. Decision 22's security-update PRs stop. Alerts for a direct dependency can still come from `package.json`, whose versions are exact. Alerts for an indirect one may stop. CI runs `bun audit` in their place (see Changes).
- A different lockfile format. `bun.lock` is text, so a change to it still shows in a diff.

**Considered options:**

- Rejected: npm with `--prefer-offline`. It saves download time, not disk; each tree is still a full copy.
- Rejected: one `node_modules` linked into every worktree. Branches that change a dependency would break each other.
- Not tried: pnpm, which also links from one store. Its default layout puts packages behind symlinks, unlike npm's tree, and it was not measured here.

**Changes:**

- Nov 19, 2026 (Ronny, the same day): CI runs `bun audit` after installing, to cover what Dependabot no longer reads. It checked 538 packages, indirect ones included, in 0.14 s (3 runs) and found nothing. A newly published advisory fails every PR's CI until the package is bumped (`bun audit fix`), a PR that touched no dependency included. Rejected: merging with the gap, and dropping Bun to keep Dependabot.
- Nov 21, 2026: `npm run typecheck` checks with Bun's checker, the one script that doesn't run on Node (decision 16).

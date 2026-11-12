---
status: accepted
date: Oct 29, 2026
---

# Milestone names and numbers

Milestones are named `M<n>: <short name>`, and a number, once given, never changes: new milestones take the next free number, whatever order they are built in, so a number never means two things. Search is M8 and dated events M9, though Search is built before M4. Each milestone's plan issue carries the same title, and its issues and PRs sit in a GitHub milestone of that name. Work of several tickets, upkeep included, gets a milestone of its own, and its GitHub milestone is closed once its build PR merges. The app version goes up one step per finished milestone that changes what runs in production (decision 36), so from M8 on it no longer matches the number: M8 ships as 0.4.0

**Why:** the decision gives its own reason; nothing else in the repo or its PRs records one.

**Changes:**

- Nov 4, 2026, widened (Ronny, after making the whole-repo deepening its own milestone, M10): work of several tickets gets a milestone, upkeep included, because issues in a milestone are easier for Ronny to find and track; a finished milestone is closed, as M0 to M3 were and M8 was on Nov 4
- Nov 10, 2026, an exception for M11, the motion inspector's polish (Ronny): it is built on `design`, where the inspector lives, slice by slice with no build PR, so its GitHub milestone closes when Ronny accepts the last slice; and the version stays at 0.5.0, because M11 changes nothing in the app or in what Scryfall and MTGJSON see, and a step taken on `design` would collide with the next milestone built from `main`
- Nov 10, 2026, M11 gets a draft build PR after all (Ronny, in the retro of slice 2): eleven commits, about 1,900 added lines, had gone in after the slice's only review, and a build PR lets Greptile review every push (decision 78). The PR runs from `design` to `main`, so it also carries the search bar's work on `design` (#235); M11's milestone now closes when it merges. The version still stays at 0.5.0
- Nov 11, 2026 (Ronny): a milestone no longer has a branch or a build PR. Each of its tickets goes into `main` through its own PR (decision 81), and the GitHub milestone groups them. It closes once its last PR merges.
- Nov 12, 2026 (Ronny): M11's version exception is now the general rule, and decision 36 states it: the version goes up only when a milestone changes what runs in production

# Archive merged agent branches before removing their names

An unpushed branch can contain the only reachable copy of work on this machine. Cleanup moves eligible merged branch tips to archive refs so a mistaken cleanup can be reversed even after Git garbage collection. It leaves active worktrees, unmerged tips and uncertain cases alone.

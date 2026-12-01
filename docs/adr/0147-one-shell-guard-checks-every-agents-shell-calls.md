# Share one shell policy across agent providers

All three agent providers use the same host, worktrees and Git branches. Each provider has an adapter for its shell calls, while one guard applies the shared rules. Independent rule sets would let the same command receive different treatment depending on which agent ran it.

# Share project memory through Mem0

Project corrections need to reach Claude, Codex and Antigravity across sessions. Mem0’s hooks capture and recall shared project memory across all three, removing the dependency on an agent remembering to search before its first edit. The maintained repository remains the source for decisions and product terminology.

## Considered Options

The previous Notion setup depended on a manual search. A Git commit trailer checked whether the search happened, but keeping that mechanism alongside automatic recall would preserve a second store or a check for a step the hooks already perform.

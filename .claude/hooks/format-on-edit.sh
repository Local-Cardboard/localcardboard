#!/bin/sh
# PostToolUse hook for Edit and Write (.claude/settings.json): formats the one
# file Claude just changed with the repo's Prettier, so the commit-time
# `prettier --check` passes first time. It never blocks an edit: a file Prettier
# can't parse, or a worktree with no node_modules in reach, is left as it is,
# silently, and the commit-time check still catches it.
#
# Prettier runs from the file's own checkout, so that checkout's .prettierignore
# decides (Markdown, the Scryfall fixtures and drizzle/ stay untouched). It is
# looked for upwards from there, as Node does, so a worktree under
# .claude/worktrees uses the main folder's.

# The tool call arrives as JSON on stdin; Node reads it, since the repo needs Node anyway.
file=$(node -e '
  let call = "";
  process.stdin.on("data", (part) => (call += part));
  process.stdin.on("end", () => {
    try {
      process.stdout.write(JSON.parse(call).tool_input?.file_path ?? "");
    } catch {}
  });
' 2>/dev/null) || exit 0
[ -f "$file" ] || exit 0
root=$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null) || exit 0

dir=$root
while [ ! -x "$dir/node_modules/.bin/prettier" ]; do
  [ "$dir" = "/" ] && exit 0
  dir=$(dirname "$dir")
done

cd "$root" && "$dir/node_modules/.bin/prettier" --write --ignore-unknown "$file" >/dev/null 2>&1
exit 0

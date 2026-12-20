// Linked worktrees share the installed hooks. Git runs each hook from the calling
// worktree's root, so resolve the backend there on every commit and push.
const findBackend = `
if [ -f apps/api/src/tools/pre-push.ts ]; then
  api=apps/api
elif [ -f src/tools/pre-push.ts ]; then
  api=.
else
  echo 'Cannot verify this checkout. Missing src/tools/pre-push.ts at the root and in apps/api.' >&2
  exit 1
fi`;

const hooks = {
  preserveUnused: ["post-commit", "post-checkout", "post-merge", "post-rewrite"],
  "pre-push": `${findBackend}
exec node "$api/src/tools/pre-push.ts" "$@"`,
  "pre-commit": `if [ ! -x node_modules/.bin/next ] || [ ! -x node_modules/.bin/lint-staged ]; then
  echo 'pre-commit: missing dependencies. Run bun install --frozen-lockfile' >&2
  exit 1
fi
${findBackend}
node_modules/.bin/next typegen "$api" &&
  { [ ! -f apps/web/package.json ] || node_modules/.bin/next typegen apps/web; } &&
  node_modules/.bin/lint-staged &&
  (npm run -s check:guides || echo 'Guide check failed. Run npm run check:guides to see the warnings.' >&2)`,
};

export default hooks;

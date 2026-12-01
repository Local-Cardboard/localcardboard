# Install with Bun and run the application on Node

Separate npm installs duplicated hundreds of megabytes in every agent worktree. Bun installs a separate locked tree per checkout from one hard-linked cache and also runs the type check, while the application and imports still run on Node.

## Considered Options

npm’s offline preference saved downloads but still copied each tree. Sharing a single installed tree would let a dependency change on one branch break another branch.

## Consequences

Installed files are hard links. Editing one in place would alter the cached dependency and other checkouts. CI audits the installed packages to cover the security updates Dependabot cannot provide for Bun.

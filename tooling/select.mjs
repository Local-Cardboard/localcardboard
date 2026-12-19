import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const head = process.env.GITHUB_SHA || "HEAD";
const base = process.env.BASE;
const both = ["api", "web"];
const changes = () =>
  git("diff", "--name-only", "--no-renames", "-z", base, head, "--").split("\0").filter(Boolean);
function select() {
  if (!base || !["pull_request", "push"].includes(process.env.GITHUB_EVENT_NAME)) return both;
  const paths = changes();
  if (
    !paths.length ||
    paths.includes("apps/api/src/tools/contract-types.ts") ||
    paths.includes("apps/api/src/lib/contract.ts") ||
    paths.some(
      (p) =>
        !p.startsWith("apps/web/") &&
        !p.startsWith("apps/api/") &&
        !p.startsWith("packages/contracts/") &&
        p !== "bun.lock",
    )
  )
    return both;
  if (paths.includes("bun.lock")) {
    // Safe narrow case for an isolated install. No record for any existing resolution
    // may change. New records must all be direct, pinned leaves owned by one app.
    const read = (ref) => Bun.JSONC.parse(git("show", ref + ":bun.lock"));
    const { workspaces: oldW, packages: oldP, ...oldOther } = read(base);
    const { workspaces: newW, packages: newP, ...newOther } = read(head);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const owners = both.filter((app) => paths.includes("apps/" + app + "/package.json"));
    if (owners.length !== 1 || !same(oldOther, newOther)) return both;
    const key = "apps/" + owners[0];
    const before = oldW[key],
      after = newW[key];
    delete oldW[key];
    delete newW[key];
    if (!same(oldW, newW) || same(before, after)) return both;
    const extra = Object.keys(newP).filter((id) => !Object.hasOwn(oldP, id));
    if (Object.keys(oldP).some((id) => !same(oldP[id], newP[id]))) return both;
    if (
      extra.some((id) => {
        const version = after.dependencies?.[id] || after.devDependencies?.[id];
        return (
          !version ||
          newP[id][0] !== id + "@" + version ||
          !same(newP[id][2], {}) ||
          Object.values(newW).some((w) => w.dependencies?.[id] || w.devDependencies?.[id])
        );
      })
    )
      return both;
  }
  return both.filter((app) =>
    paths.some((p) => p.startsWith("apps/" + app + "/") || p.startsWith("packages/contracts/")),
  );
}
let selected;
try {
  selected = select();
} catch (error) {
  console.warn("Uncertain diff, checking both applications", error.message);
  selected = both;
}
const output = both.map((app) => app + "=" + selected.includes(app)).join("\n") + "\n";
console.log(output.trim());
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);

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

  const environment = {
    ...process.env,
    TURBO_SCM_BASE: git("rev-parse", base).trim(),
    TURBO_SCM_HEAD: git("rev-parse", head).trim(),
  };
  const graph = JSON.parse(
    execFileSync("bun", ["run", "--silent", "affected"], {
      encoding: "utf8",
      env: environment,
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
  const tasks = graph.tasks.filter((t) => t.task === "build").map((t) => t.package);
  console.log("Affected builds", JSON.stringify(tasks));
  const apps = both.filter((app) => tasks.includes("@lcb/" + app));
  return apps.length ? apps : both;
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

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { errorMessage } from "@/lib/error-message";

const USAGE = `npm run graph:extract [-- --allow-partial]
Runs graphify extract . --backend claude --model claude-sonnet-5-5 --token-budget 6000
--allow-dedup-shrink in the main checkout, with the key from
~/.config/localcardboard/anthropic-api-key.`;
const EXTRACT = [
  "extract",
  ".",
  "--backend",
  "claude",
  "--model",
  "claude-sonnet-5-5",
  "--token-budget",
  "6000",
  "--allow-dedup-shrink",
];

function main(): number {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean" },
      "allow-partial": { type: "boolean" },
      "key-file": { type: "string" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const own = realpathSync(git("rev-parse", "--absolute-git-dir"));
  if (own !== realpathSync(git("rev-parse", "--path-format=absolute", "--git-common-dir"))) {
    throw new Error("run it in the main checkout: a worktree copies the main checkout's graph");
  }
  const keyFile = values["key-file"] ?? join(homedir(), ".config/localcardboard/anthropic-api-key");
  const key = readFileSync(keyFile, "utf8").trim();
  if (!key) throw new Error(`${keyFile} is empty`);
  const partial = values["allow-partial"] ? ["--allow-partial"] : [];
  const ran = spawnSync(process.env.LCB_GRAPHIFY || "graphify", [...EXTRACT, ...partial], {
    cwd: git("rev-parse", "--show-toplevel"),
    stdio: "inherit",
    env: { ...process.env, ANTHROPIC_API_KEY: key },
  });
  if (ran.error) throw ran.error;
  return ran.status ?? 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`graph:extract: ${errorMessage(error)}`);
  process.exitCode = 1;
}

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export async function orMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export const names = async (folder: string) => (await orMissing(readdir(folder)))?.sort() ?? [];

const OWNER_ONLY = [
  ".ssh/t3-device-host",
  ".transitions-dev.json",
  ".codex/auth.json",
  ".codex/.credentials.json",
  ".claude/.credentials.json",
  ".claude.json",
  ".gemini/antigravity-cli/mcp_oauth_tokens.json",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".t3/service.env",
  ".t3/userdata/secrets",
];
// Leftover Graphify and Mem0 keys (decision 158), agy's plugin secrets, and Claude's ~/.claude.json copies.
const OPTIONAL_OWNER_ONLY = [
  ".config/localcardboard/anthropic-api-key",
  ".config/localcardboard/mem0.env",
  ".claude/plugins/data/mem0-mem0-plugins/api-key",
  ".codex/plugins/data/mem0-mem0-plugins/api-key",
  ".config/antigravity/plugin-secrets.json",
  ".config/antigravity/credential-user-scope",
  ".claude/.claude.json",
];
const INSTANCE_OWNER_ONLY = ["antigravity-oauth-token", "acp_token.json", "mcp_oauth_tokens.json"];
const PRIVATE_FOLDERS = [
  ".ssh",
  ".aws",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".config/localcardboard",
  ".config/antigravity",
  ".claude/backups",
  ".t3/userdata/secrets",
];
// T3 writes its settings 0664 inside this folder, so the folder keeps them private.
const OWNER_ONLY_FOLDERS = [".t3/userdata"];
// T3's settings hold a GitHub token beside the MCP and skill lists the inventory reads, so only a
// direct read of the file itself is let through, as for ~/.claude.json.
const TOKEN_HOLDERS = [".t3/userdata/settings.json"];

/** Whether `file` is one of the token-holding configs read directly rather than through a link. */
export async function isDirectRead(home: string, file: string, real: string): Promise<boolean> {
  const allowed = [join(home, ".claude.json"), join(home, ".t3", "userdata", "settings.json")];
  if (!allowed.includes(file)) return false;
  const realHome = await orMissing(realpath(home));
  return realHome !== undefined && real === join(realHome, relative(home, file));
}

export async function privateFiles(home: string, instances: string[]) {
  const claudeCopies = (await names(join(home, ".claude", "backups")))
    .filter((name) => name.startsWith(".claude.json.backup."))
    .map((name) => join(home, ".claude", "backups", name));
  const optional = [
    ...OPTIONAL_OWNER_ONLY.map((path) => join(home, path)),
    ...(await names(join(home, ".mem0"))).map((name) => join(home, ".mem0", name, "api-key")),
    ...claudeCopies,
  ];
  const files = [
    ...OWNER_ONLY.map((path) => join(home, path)),
    ...optional,
    ...instances.flatMap((instance) =>
      INSTANCE_OWNER_ONLY.map((name) => join(instance, "antigravity-acp", name)),
    ),
  ];
  return { files, optional, folders: OWNER_ONLY_FOLDERS.map((path) => join(home, path)) };
}

export async function secretPaths(home: string, instances: string[]): Promise<string[]> {
  const realHome = (await orMissing(realpath(home))) ?? home;
  const { files } = await privateFiles(home, instances);
  const paths = [
    ...files,
    ...[...PRIVATE_FOLDERS, ...TOKEN_HOLDERS].map((path) => join(home, path)),
  ];
  const found = new Set<string>();
  await Promise.all(
    paths.map(async (path) => {
      if ((await orMissing(lstat(path))) === undefined) return;
      const parent = await orMissing(realpath(dirname(path)));
      found.add(parent ? join(parent, basename(path)) : join(realHome, relative(home, path)));
      const real = await orMissing(realpath(path));
      if (real !== undefined) found.add(real);
    }),
  );
  return [...found];
}

const antigravityRoot = (home: string) => join(home, ".t3", "userdata", "providers", "antigravity");

export async function antigravityInstances(home: string): Promise<string[]> {
  const root = antigravityRoot(home);
  const entries = (await orMissing(readdir(root, { withFileTypes: true }))) ?? [];
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
}

/** The folder of the T3 Antigravity instance `instanceId`, which T3 names by its SHA-256. */
export function antigravityInstance(home: string, instanceId: string): string {
  return join(antigravityRoot(home), createHash("sha256").update(instanceId).digest("hex"));
}

export function runCommand(
  command: string,
  args: string[],
  { cwd, env, seconds }: { cwd: string; env: NodeJS.ProcessEnv; seconds: number },
): Promise<Ran> {
  const begun = performance.now();
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        env,
        timeout: seconds * 1000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        // At the deadline execFile closes the CLI's output, so one that exited but left a
        // child holding that output open reports exit 0.
        const late = performance.now() - begun >= seconds * 1000;
        const code = typeof error?.code === "number" ? error.code : -1;
        resolve({ status: late || error ? code : 0, stdout, stderr });
      },
    );
    // A CLI that reads stdin, as codex exec does, would otherwise wait out its timeout.
    child.stdin?.end();
  });
}

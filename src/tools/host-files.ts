// Facts about this server's files that host:check and the agent inventory both need: which
// paths hold secrets, where T3's Antigravity instances live, and running a CLI with a deadline.
import { execFile } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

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
  ".config/localcardboard/anthropic-api-key",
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
// Leftover Mem0 credential files stay owner-only while on disk, without warning once removed (decision 158).
const OPTIONAL_OWNER_ONLY = [
  ".config/localcardboard/mem0.env",
  ".claude/plugins/data/mem0-mem0-plugins/api-key",
  ".codex/plugins/data/mem0-mem0-plugins/api-key",
];
const INSTANCE_OWNER_ONLY = ["antigravity-oauth-token", "acp_token.json", "mcp_oauth_tokens.json"];
const PRIVATE_FOLDERS = [
  ".ssh",
  ".aws",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".config/localcardboard",
  ".t3/userdata/secrets",
];

export async function privateFiles(home: string, instances: string[]) {
  const mem0Keys = [
    ...OPTIONAL_OWNER_ONLY.map((path) => join(home, path)),
    ...(await names(join(home, ".mem0"))).map((name) => join(home, ".mem0", name, "api-key")),
  ];
  const files = [
    ...OWNER_ONLY.map((path) => join(home, path)),
    ...mem0Keys,
    ...instances.flatMap((instance) =>
      INSTANCE_OWNER_ONLY.map((name) => join(instance, "antigravity-acp", name)),
    ),
  ];
  return { files, mem0Keys };
}

export async function secretPaths(home: string, instances: string[]): Promise<string[]> {
  const { files } = await privateFiles(home, instances);
  const paths = [...files, ...PRIVATE_FOLDERS.map((folder) => join(home, folder))];
  const real = await Promise.all(paths.map((path) => orMissing(realpath(path))));
  return real.filter((path) => path !== undefined);
}

export async function antigravityInstances(home: string): Promise<string[]> {
  const root = join(home, ".t3", "userdata", "providers", "antigravity");
  const entries = (await orMissing(readdir(root, { withFileTypes: true }))) ?? [];
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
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

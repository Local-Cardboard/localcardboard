// Kernel limits for an agent under test, which needs no root: Landlock lets it write only to
// its own folders and read only what it needs, and a seccomp filter refuses Unix sockets, which
// is how it would reach this machine's Postgres. Agents have worked around weaker limits.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir, totalmem } from "node:os";
import { join } from "node:path";
import { CLAUDE_CONFIG, PROJECT } from "./paths.ts";

const GIB = 1024 ** 3;
const AGENT_CPUS = 4;
const AGENT_MEMORY_GIB = 5;
const SLICE_MEMORY_SHARE = 2 / 3;
const READ = "read-file,read-dir,execute";
const WRITE = `${READ},write-file,truncate,refer,remove-dir,remove-file,make-dir,make-reg,make-sym,make-sock,make-fifo`;

// Sizes default eval concurrency to fit both the shared systemd slice memory cap (2/3 of RAM,
// 5 GiB per agent) and the per-agent CPU slice (4 CPUs via taskset), avoiding oversubscription
// and cgroup OOM kills on machines with 16–32 GB RAM.
export function defaultEvalConcurrency(
  cpus = availableParallelism(),
  totalMemoryBytes = totalmem(),
): number {
  const byCpu = Math.floor(cpus / AGENT_CPUS);
  const sliceMemoryBytes = Math.round(totalMemoryBytes * SLICE_MEMORY_SHARE);
  const byMemory = Math.floor(sliceMemoryBytes / (AGENT_MEMORY_GIB * GIB));
  return Math.max(1, Math.min(byCpu, byMemory));
}

// Classic BPF for x86-64: socket(AF_UNIX, ...) fails with EACCES, everything else runs.
const NO_UNIX_SOCKETS = [
  [0x20, 0, 0, 4], // architecture
  [0x15, 0, 5, 0xc000003e], // not x86-64: allow
  [0x20, 0, 0, 0], // system call
  [0x15, 0, 3, 41], // not socket: allow
  [0x20, 0, 0, 16], // its family
  [0x15, 0, 1, 1], // not AF_UNIX: allow
  [0x06, 0, 0, 0x0005000d], // refuse
  [0x06, 0, 0, 0x7fff0000], // allow
] as const;

function filter() {
  const bytes = Buffer.alloc(NO_UNIX_SOCKETS.length * 8);
  NO_UNIX_SOCKETS.forEach(([code, yes, no, value], index) => {
    bytes.writeUInt16LE(code, index * 8);
    bytes.writeUInt8(yes, index * 8 + 2);
    bytes.writeUInt8(no, index * 8 + 3);
    bytes.writeUInt32LE(value, index * 8 + 4);
  });
  return bytes;
}

// Memory limits through the user's systemd, where there is one: 5 GB for each agent, and two thirds of
// the machine for all of them together. What goes over loses its largest process, instead of the
// machine losing its Postgres.
const SLICE = "localcardboardevals.slice";
function memoryLimit(dir: string) {
  const runtime = `/run/user/${process.getuid?.()}`;
  if (!existsSync(`${runtime}/systemd/private`)) return [];
  const all = `MemoryMax=${Math.round(totalmem() * SLICE_MEMORY_SHARE)}`;
  execFileSync(
    "systemctl",
    ["--user", "set-property", "--runtime", SLICE, all, "MemorySwapMax=0"],
    {
      env: { ...process.env, XDG_RUNTIME_DIR: runtime },
    },
  );
  return [
    ...["env", `XDG_RUNTIME_DIR=${runtime}`, "systemd-run", "--user", "--scope", "-q", "--collect"],
    // Without this, systemd fills in $NAME and ${NAME} in the scripts we run.
    ...["--expand-environment=no", `--slice=${SLICE}`],
    ...[
      "-p",
      `MemoryMax=${AGENT_MEMORY_GIB}G`,
      "-p",
      "MemorySwapMax=0",
      "-p",
      "OOMPolicy=continue",
    ],
    ...["env", `XDG_RUNTIME_DIR=${join(dir, "run")}`],
  ];
}

// The command and arguments that run `command` inside the limits.
export function confined(dir: string, gitDir: string, command: string[]) {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error(
      "The agent evals confine agents with Landlock and seccomp: run them on x64 Linux.",
    );
  }
  const seccomp = join(dir, "seccomp.bpf");
  writeFileSync(seccomp, filter());
  const home = homedir();
  const readable = [
    ...["/usr", "/bin", "/lib", "/lib64", "/etc", "/proc", "/sys", "/run/systemd/resolve"],
    ...["node_modules", "apps/api/node_modules", "apps/web/node_modules"].map((path) =>
      join(PROJECT, path),
    ),
    ...[".local", ".bun", ".cargo", ".rustup"].map((path) => join(home, path)),
    gitDir,
  ];
  const rules = [
    ...readable.filter((path) => existsSync(path)).map((path) => `path-beneath:${READ}:${path}`),
    ...[dir, "/tmp", "/dev", CLAUDE_CONFIG].map((path) => `path-beneath:${WRITE}:${path}`),
  ].flatMap((rule) => ["--landlock-rule", rule]);
  // Test runners and compilers size themselves by the CPUs they may use.
  const first = Math.floor(Math.random() * Math.max(1, availableParallelism() - AGENT_CPUS + 1));
  return [
    ...memoryLimit(dir),
    ...["taskset", "-c", `${first}-${Math.min(first + AGENT_CPUS, availableParallelism()) - 1}`],
    "setpriv",
    "--no-new-privs",
    "--landlock-access",
    "fs",
    ...rules,
    "--seccomp-filter",
    seccomp,
    ...command,
  ];
}

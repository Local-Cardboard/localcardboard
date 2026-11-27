import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "lcb-search-proof-"));
const outfile = join(directory, "prove-search-text.mjs");
const removeBundle = () => rmSync(directory, { recursive: true, force: true });
process.once("exit", removeBundle);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    removeBundle();
    process.kill(process.pid, signal);
  });
}
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: [fileURLToPath(new URL("./prove-search-text.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  format: "esm",
  target: `node${process.versions.node}`,
  // tsx enables this, which calls Object.defineProperty each time a named closure is created.
  keepNames: false,
  sourcemap: "inline",
  metafile: true,
  outfile,
});
// The files the proof runs, by their paths from the repository's root.
const inputFiles = [...Object.keys(metafile.inputs), "src/tools/prove-search-text.mjs"]
  .map((file) => file.replaceAll("\\", "/"))
  .sort();
const hash = createHash("sha256");
for (const file of inputFiles) {
  hash
    .update(`${file}\0`)
    .update(readFileSync(join(root, file)))
    .update("\0");
}
// A run of the deep scope waits for any other heavy run on the machine, after the build,
// so it proves the files as they were when it was asked to. --check-record,
// --inputs-hash and --text run no scope, so they never wait. The lock's module is loaded
// only here: it is the first TypeScript file Node loads, which costs every other run
// about 90 ms.
const args = process.argv.slice(2);
if (
  args.includes("--deep") &&
  !args.some((arg) => /^--(check-record|inputs-hash|text)\b/.test(arg))
) {
  const { holdHeavyRunLock } = await import("./machine-lock.ts");
  await holdHeavyRunLock("prove:search-text --deep");
}
const proof = new Worker(outfile, {
  argv: args,
  workerData: { mode: "main", inputsSha256: hash.digest("hex"), inputFiles },
});
const [code] = await once(proof, "exit");
process.exitCode = code;

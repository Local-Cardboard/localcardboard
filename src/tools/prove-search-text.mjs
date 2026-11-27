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
const args = process.argv.slice(2);
const proof = new Worker(outfile, {
  argv: args,
  workerData: { mode: "main", inputsSha256: hash.digest("hex"), inputFiles },
});
const [code] = await once(proof, "exit");
process.exitCode = code;

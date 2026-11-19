import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";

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
await build({
  entryPoints: [fileURLToPath(new URL("./prove-search-text.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  format: "esm",
  target: `node${process.versions.node}`,
  // tsx enables this, which calls Object.defineProperty each time a named closure is created.
  keepNames: false,
  sourcemap: "inline",
  outfile,
});
const proof = new Worker(outfile, { argv: process.argv.slice(2), workerData: null });
const [code] = await once(proof, "exit");
process.exitCode = code;

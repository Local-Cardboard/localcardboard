import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = mkdtempSync(join(tmpdir(), "lcb-search-proof-"));
const outfile = join(directory, "prove-search-text.mjs");
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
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
await import(pathToFileURL(outfile).href);

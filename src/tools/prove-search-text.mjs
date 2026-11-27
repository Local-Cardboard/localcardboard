import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build, transform } from "esbuild";

// V8 has the launcher that Node loaded, even if an editor has since saved over it.
async function loadedLauncherSource() {
  const url = import.meta.url;
  const session = new Session();
  session.connect();
  try {
    let scriptId;
    session.on("Debugger.scriptParsed", ({ params }) => {
      if ((params.embedderName ?? params.url) === url) scriptId = params.scriptId;
    });
    await session.post("Debugger.enable");
    if (scriptId === undefined) throw new Error("Could not identify the loaded proof launcher");
    const { scriptSource } = await session.post("Debugger.getScriptSource", { scriptId });
    return scriptSource;
  } finally {
    session.disconnect();
  }
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const configuredNodeMajor = readFileSync(join(root, ".nvmrc"), "utf8").trim();
const runtimeNodeMajor = process.versions.node.split(".")[0];
const printOptions = {
  legalComments: "none",
  minifyWhitespace: true,
  minifySyntax: false,
  minifyIdentifiers: false,
  treeShaking: false,
  ignoreAnnotations: true,
};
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
const { metafile, outputFiles } = await build({
  ...printOptions,
  absWorkingDir: root,
  entryPoints: [fileURLToPath(new URL("./prove-search-text.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  format: "esm",
  target: `node${runtimeNodeMajor}`,
  // tsx enables this, which calls Object.defineProperty each time a named closure is created.
  keepNames: false,
  metafile: true,
  write: false,
  outfile,
});
if (outputFiles.length !== 1) throw new Error("Expected one search text proof bundle");
const bundle = outputFiles[0].contents;
const launcher = await transform(await loadedLauncherSource(), printOptions);
const inputsSha256 = createHash("sha256")
  .update(bundle)
  .update("\0")
  .update(JSON.stringify([launcher.code, configuredNodeMajor, runtimeNodeMajor]))
  .digest("hex");
writeFileSync(outfile, bundle);

const inputFiles = [...Object.keys(metafile.inputs), "src/tools/prove-search-text.mjs", ".nvmrc"]
  .map((file) => file.replaceAll("\\", "/"))
  .sort();
const args = process.argv.slice(2);
const proof = new Worker(outfile, {
  argv: args,
  workerData: { mode: "main", inputsSha256, inputFiles },
});
const [code] = await once(proof, "exit");
process.exitCode = code;

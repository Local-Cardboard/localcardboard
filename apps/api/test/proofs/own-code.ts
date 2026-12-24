import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";

interface Reach {
  // Private functions to export.
  names: string[];
  // Text in the module and what takes its place, to run it without one of its steps.
  without?: [string, string];
}

// Runs a module's own code with some of its private functions exported, so a proof checks
// the code players use without the module exporting more for it. It follows only imports
// from the module's own folder.
export async function ownCode<Code>(path: string, { names, without }: Reach): Promise<Code> {
  let source = readFileSync(path, "utf8");
  if (without) {
    if (source.split(without[0]).length !== 2) throw new Error(`${path} lacks ${without[0]} once`);
    source = source.replace(without[0], () => without[1]);
  }
  return (await import(asUrl(path, `${source}\nexport { ${names.join(", ")} };`))) as Code;
}

function asUrl(path: string, source: string): string {
  const plain = stripTypeScriptTypes(source).replace(
    /^(import [^;]*?from |\} from )"(\.\/[\w-]+)";$/gm,
    (_, start: string, name: string) => {
      const file = join(dirname(path), `${name}.ts`);
      return `${start}"${asUrl(file, readFileSync(file, "utf8"))}";`;
    },
  );
  return `data:text/javascript;base64,${Buffer.from(plain).toString("base64")}`;
}

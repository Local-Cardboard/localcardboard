import { execFileSync } from "node:child_process";

/** What the API's own code gives. It has its own import paths, so it runs in its own folder. */
export function askApi(module: string, value: string, input: unknown = null): unknown {
  const read = `import * as api from "@/lib/${module}"; const input = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(${value}));`;
  const args = ["--import", "tsx", "--input-type=module", "-e", read, "--", JSON.stringify(input)];
  return JSON.parse(execFileSync(process.execPath, args, { cwd: "../api", encoding: "utf8" }));
}

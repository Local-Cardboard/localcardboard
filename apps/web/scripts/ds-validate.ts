import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANY_COLOR,
  colorAdvice,
  files,
  folder,
  metas,
  read,
  theme,
  TOKEN_DECLARED,
  unknownTokens,
  web,
} from "./ds-system.ts";

// Checks the design system as a whole. Oxlint checks each file (ds-rules.ts and @shadcn/lint).
// With --hook, reads the edited file from Claude Code, runs Oxlint on it too, and exits 2 to
// send any errors back.

const repo = fileURLToPath(new URL("../../", web));
const errors: string[] = [];
const report = (file: string, message: string) => errors.push(`apps/web/${file} ${message}`);

function checkSystem() {
  if (read("app/theme.css") !== theme) {
    report("app/theme.css", "doesn't match DESIGN.md. Run npm run web:theme.");
  }

  const names = new Set(metas.map(({ meta }) => meta.component));
  const page = readdirSync(new URL("app/kitchen-sink/", web))
    .map((file) => read(`app/kitchen-sink/${file}`))
    .join("\n");
  for (const file of files.filter((name) => name.endsWith(".tsx"))) {
    const name = file.replace(".tsx", "");
    if (!files.includes(`${name}.meta.ts`)) {
      report(`${folder}/${file}`, `needs ${name}.meta.ts beside it. Copy button.meta.ts.`);
    }
  }
  for (const { file, meta } of metas) {
    const source = file.replace(".meta.ts", ".tsx");
    if (
      !files.includes(source) ||
      !read(`${folder}/${source}`).includes(`function ${meta.component}(`)
    ) {
      report(`${folder}/${file}`, `describes ${meta.component}, but ${source} doesn't export it.`);
    }
    if (!new RegExp(`<${meta.component}\\b`).test(page)) {
      report(`${folder}/${source}`, "isn't on the kitchen sink. Add it with its hardest states.");
    }
    const advice = [meta.example, ...meta.whenNotToUse.map(({ instead }) => instead)].join(" ");
    for (const [, name = ""] of advice.matchAll(/<([A-Z]\w*)/g)) {
      if (!names.has(name)) report(`${folder}/${file}`, `mentions <${name}>, which doesn't exist.`);
    }
  }

  // Oxlint doesn't read CSS.
  for (const file of readdirSync(new URL("app/", web), { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".css") || file === "theme.css") continue;
    read(`app/${file}`)
      .split("\n")
      .forEach((line, index) => {
        const at = `app/${file}:${index + 1}`;
        for (const [color] of line.matchAll(ANY_COLOR))
          report(at, `${color}: ${colorAdvice(color)}`);
        for (const name of unknownTokens(line)) report(at, `${name} isn't in DESIGN.md.`);
        for (const [, name] of line.matchAll(TOKEN_DECLARED)) {
          report(at, `declares ${name}. Add it to DESIGN.md and run npm run web:theme.`);
        }
      });
  }
}

function lint(file: string) {
  const { status, stdout, stderr } = spawnSync(
    "node_modules/.bin/oxlint",
    ["--max-warnings", "0", "--no-error-on-unmatched-pattern", file],
    { cwd: repo, encoding: "utf8" },
  );
  if (status !== 0) errors.push(`${stdout}${stderr}`.trim());
}

const hook = process.argv.includes("--hook");
if (hook) {
  const { tool_input: input } = JSON.parse(readFileSync(0, "utf8"));
  const file = relative(repo, String(input?.file_path ?? ""));
  if (!/^apps\/web\/(?:DESIGN\.md|.+\.(?:tsx?|css))$/.test(file)) process.exit();
  if (/\.tsx?$/.test(file)) lint(file);
}
checkSystem();
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = hook ? 2 : 1;
}

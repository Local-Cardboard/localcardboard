import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkoutOf,
  editedFiles,
  firstNotice,
  type HookInput,
  sameRepository,
  startTracking,
} from "./ds-edited.ts";

// Checks the design system as a whole. Oxlint checks each file (ds-rules.ts and @shadcn/lint).
// With --hook, reads what Claude Code just did, runs Oxlint on the files it edited too, and exits
// 2 to send any errors back. With --before, only notes the files already there before a shell
// command.

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const hook = process.argv.includes("--hook");
let edited: string[] = [];
let checked = () => {};
let linted = true;

const isWeb = (file: string) => /^apps\/web\/(?:DESIGN\.md|.+\.(?:tsx?|css))$/.test(file);

if (process.argv.includes("--before")) {
  const input = JSON.parse(readFileSync(0, "utf8")) as HookInput;
  const root = checkoutOf(input);
  if (root && sameRepository(root, repo)) startTracking(input, root);
  process.exit();
}
if (hook) {
  const input = JSON.parse(readFileSync(0, "utf8")) as HookInput;
  const root = checkoutOf(input);
  if (!root || !sameRepository(root, repo)) process.exit();
  const found = editedFiles(input, root);
  edited = found.files.filter(isWeb);
  checked = found.checked;
  if (edited.length > 0 && join(root, "/") !== repo) {
    // Its rules are code from its own branch, which nobody may have reviewed, so never run them
    // from here. Ours don't fit its tokens and components.
    checked();
    if (!firstNotice(input, root)) process.exit();
    console.error(
      `Design system checks don't run by themselves in ${root}. If you trust its branch, run npm run web:lint there after you edit apps/web.`,
    );
    process.exit(2);
  }
  if (edited.length === 0) process.exit();
  // Claude Code only passes errors back on 2, and a crash exits 1.
  process.on("uncaughtException", (error) => {
    console.error(error);
    process.exit(2);
  });
}
// Loaded here because a mistake in DESIGN.md or a component's notes throws on import.
const {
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
} = await import("./ds-system.ts");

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
    if (
      !meta.restyle &&
      files.includes(source) &&
      !/\bvariants: \{/.test(read(`${folder}/${source}`))
    ) {
      report(`${folder}/${file}`, "needs restyle, which says what to do instead of restyling it.");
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
      // Blanks selectors, where #add is an id and not a color.
      .replace(/[^;{}]*\{/g, (selector) => selector.replace(/./g, " "))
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

function lint(paths: string[]) {
  const { status, stdout, stderr } = spawnSync(
    "node_modules/.bin/oxlint",
    [
      "--max-warnings",
      "0",
      "--threads=4",
      "--no-error-on-unmatched-pattern",
      "--format=unix",
      ...paths,
    ],
    { cwd: repo, encoding: "utf8", env: { RAYON_NUM_THREADS: "4", ...process.env } },
  );
  if (status !== 0) errors.push(`${stdout}${stderr}`.trim());
  // Without a count of problems, Oxlint stopped before it checked anything.
  linted = status === 0 || /^\d+ problems?$/m.test(stdout);
}

const code = edited.filter((file) => /\.tsx?$/.test(file));
if (code.length > 0) lint(code);
checkSystem();
if (linted) checked();
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = hook ? 2 : 1;
}

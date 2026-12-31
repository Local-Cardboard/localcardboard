import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

// Checks the design system as a whole. Oxlint checks each file (ds-rules.ts and @shadcn/lint).
// With --hook, reads what Claude Code just did, runs Oxlint on the files it edited too, and exits
// 2 to send any errors back. A shell command doesn't say what it edited, so Git and the clock do.

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const hook = process.argv.includes("--hook");
let edited: string[] = [];

/** Uncommitted files that changed since the command started. */
function editedByShell(duration = Infinity) {
  // Allows for the time between the command's end and this check.
  const since = Date.now() - duration - 2000;
  const { stdout } = spawnSync(
    "git",
    ["ls-files", "-z", "--modified", "--others", "--exclude-standard", "--", "apps/web"],
    { cwd: repo, encoding: "utf8" },
  );
  // A move keeps the time of the last edit, but not ctime.
  return [...new Set(stdout.split("\0"))].filter(
    (file) => file && existsSync(repo + file) && statSync(repo + file).ctimeMs >= since,
  );
}

if (hook) {
  const {
    tool_name: tool,
    tool_input: input,
    duration_ms: duration,
  } = JSON.parse(readFileSync(0, "utf8"));
  const path = String(input?.file_path ?? "");
  edited = (
    tool === "Bash"
      ? editedByShell(duration)
      : [relative(repo, existsSync(path) ? realpathSync(path) : path)]
  ).filter((file) => /^apps\/web\/(?:DESIGN\.md|.+\.(?:tsx?|css))$/.test(file));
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
    ["--max-warnings", "0", "--threads=4", "--no-error-on-unmatched-pattern", ...paths],
    { cwd: repo, encoding: "utf8", env: { RAYON_NUM_THREADS: "4", ...process.env } },
  );
  if (status !== 0) errors.push(`${stdout}${stderr}`.trim());
}

const code = edited.filter((file) => /\.tsx?$/.test(file));
if (code.length > 0) lint(code);
checkSystem();
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = hook ? 2 : 1;
}

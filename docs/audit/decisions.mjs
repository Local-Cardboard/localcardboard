// Builds and checks the decision classification for the backend audit.
//
//   node docs/audit/decisions.mjs          rewrite decision-classification.md from the data
//   node docs/audit/decisions.mjs --check  fail when the inventory, evidence or links are off
//
// Data: decisions.jsonl (one line per record in docs/adr) and removed-decisions.tsv
// (one line per number that is no longer in docs/adr).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const HERE = "docs/audit";
const TABLE = `${HERE}/decision-classification.md`;
const REPORT = `${HERE}/backend-architecture-audit.md`;
const BASE = "8641a9f8";

const records = readFileSync(`${HERE}/decisions.jsonl`, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const removed = readFileSync(`${HERE}/removed-decisions.tsv`, "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [number, title, left, how, destination] = line.split("\t");
    return { number: Number(number), title, left, how, destination };
  });

const CLASSES = {
  enforced: "Enforced",
  "active-unenforced": "Active, not enforced",
  historical: "Historical context",
  superseded: "Superseded",
};
const HELD_BY = { architecture: "architecture", types: "types", tests: "tests", none: "nothing" };
const SECTIONS = [
  ["Find a shop and follow its link", [24, 27, 28, 161, 164, 170]],
  ["Read stock and accept a delivery", [6, 7, 163, 80, 142, 162]],
  ["Search for a card or copy", [55, 56, 58, 60, 64, 65, 68, 69, 71, 73, 120, 123, 167, 168]],
  ["Refresh search and suggest names", [159, 165, 160, 138, 154]],
  ["Check a deck", [124, 125, 126, 127, 166]],
  ["Run an import", [85, 151, 35, 36, 139, 39]],
  ["Update the catalogue and tags", [4, 30, 31, 33, 34, 47, 49, 52, 92, 57, 145]],
  ["Update market prices", [5, 41, 42, 43, 45]],
  ["Run the backend and test a change", [1, 2, 3, 9, 18, 86, 93, 95, 150, 152, 153, 158, 169]],
];

const pad = (number) => String(number).padStart(4, "0");
const heldBy = (mechanism) =>
  mechanism
    .split("+")
    .map((part) => HELD_BY[part] ?? part)
    .join(", ");
const POINTER = /^`?([\w./@[\]-]+\.[a-z]+)(?::(\d+)(?:[-–](\d+))?)?`?/;

function headingAnchors(text) {
  return new Set(
    [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, heading]) =>
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, "")
        .replaceAll(" ", "-"),
    ),
  );
}

function evidenceLine(text) {
  const match = POINTER.exec(text);
  if (!match || !existsSync(match[1])) return text;
  const [whole, path, line] = match;
  const label = line ? `${path}:${line}` : path;
  return `[${label}](../../${path})${text.slice(whole.length)}`;
}

function build() {
  const byNumber = new Map(records.map((record) => [record.number, record]));
  const count = (name) => records.filter((record) => record.class === name).length;
  const partly = records.filter((record) => record.class === "enforced" && record.partial).length;
  const out = [];
  out.push(
    "# Backend decision records by enforcement",
    "",
    `Base revision \`${BASE}\`, December 15, 2026. This file is generated. Edit [decisions.jsonl](decisions.jsonl) or [removed-decisions.tsv](removed-decisions.tsv), then run \`node docs/audit/decisions.mjs\`. The [audit report](backend-architecture-audit.md) ranks the findings.`,
    "",
    "## Summary",
    "",
    `The highest decision number is ${Math.max(...records.map((r) => r.number), ...removed.map((r) => r.number))}. ${records.length} records are in [docs/adr](../adr/README.md). ${removed.filter((r) => r.how !== "Never filed").length} were removed and ${removed.filter((r) => r.how === "Never filed").length} numbers were never filed.`,
    "",
    "| Class | Records | Meaning |",
    "| --- | ---: | --- |",
    `| Enforced | ${count("enforced")} | Architecture, types or tests make the rule hold. ${partly} of these have a stated gap. |`,
    `| Active, not enforced | ${count("active-unenforced")} | People and agents must still follow the rule. Only prose holds it. |`,
    `| Historical context | ${count("historical")} | The record no longer guides work and is kept for its reasons. No current record fits: every record still states a rule in force or was replaced. |`,
    `| Superseded | ${count("superseded")} | A later record replaced it. |`,
    "",
    "Each class answers one question: what stops a change that breaks the rule? A test counts when its title is named and it would fail. A check that runs only in a rehearsal counts too, with the gap stated. A type counts when the wrong state cannot be written. Architecture counts when the code offers no other path, or when lint or CI refuses the change.",
    "",
    "The lead checked every evidence pointer below by script. Each file exists, each line is inside the file and each quoted test title is in its test file. The full suite passed at the base revision with the daemon tests required. Reviewers read the tests. They did not run them one by one.",
    "",
  );
  for (const [title, numbers] of SECTIONS) {
    out.push(`## ${title}`, "", "| Record | Class | Held by | Gap |", "| --- | --- | --- | --- |");
    for (const number of numbers) {
      const record = byNumber.get(number);
      out.push(
        `| [${pad(number)}](#${pad(number)}) ${record.title} | ${CLASSES[record.class]} | ${heldBy(record.mechanism)} | ${record.partial ? "Yes" : "No"} |`,
      );
    }
    out.push("");
    for (const number of numbers) {
      const record = byNumber.get(number);
      out.push(
        `### ${pad(number)}`,
        "",
        `[${record.title}](../../${record.file}). **${CLASSES[record.class]}**, held by ${heldBy(record.mechanism)}.`,
        "",
        `- **Rule today.** ${record.rule}`,
        `- **Original reason.** ${record.rationale}`,
      );
      if (record.partial) out.push(`- **Gaps and exceptions.** ${record.partial}`);
      if (record.uncertainty) out.push(`- **Doubt.** ${record.uncertainty}`);
      if (record.drift) out.push(`- **Drift.** ${record.drift}`);
      if (record.leadCheck) out.push(`- **Run in this audit.** ${record.leadCheck}`);
      if (record.followup) out.push(`- **Follow-up.** ${record.followup}`);
      out.push("- **Evidence.**");
      for (const item of record.evidence) out.push(`  - ${evidenceLine(item)}`);
      out.push("");
    }
  }
  out.push(
    "## Numbers that are no longer in docs/adr",
    "",
    "The index says gaps reflect the original numbering. Git history shows most gaps are removed records. The December 1 audit moved or combined many of them. Its inventory was deleted from the tree a week later and survives in history.",
    "",
    "```sh",
    "git show 4760ef04^:docs/research/adr-audit.md",
    "```",
    "",
    "“Left in” names the commit that removed the file. Read a removed record with `git show <commit>^:docs/adr/<file>`. A destination marked **gone** no longer exists at the base revision.",
    "",
    "| Number | Former subject | Left in | What happened | Destination |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const row of removed) {
    out.push(
      `| ${pad(row.number)} | ${row.title || ""} | ${row.left ? `\`${row.left}\`` : ""} | ${row.how} | ${row.destination || ""} |`,
    );
  }
  out.push(
    "",
    "## Check this file",
    "",
    "```sh",
    "node docs/audit/decisions.mjs --check",
    "```",
    "",
    "The check fails when a record in `docs/adr` is missing from the data or listed twice, when a number from 1 to the highest is unaccounted for, when an evidence pointer does not resolve, or when a link in the two audit files is broken.",
    "",
  );
  return out.join("\n");
}

function check() {
  const problems = [];
  const present = readdirSync("docs/adr")
    .map((name) => /^(\d{4})-.+\.md$/.exec(name))
    .filter(Boolean)
    .map((match) => [Number(match[1]), `docs/adr/${match[0]}`]);
  const seen = new Map();
  for (const record of records) seen.set(record.number, (seen.get(record.number) ?? 0) + 1);
  for (const [number, file] of present) {
    if (!seen.has(number)) problems.push(`${file} is not classified`);
    if (seen.get(number) > 1) problems.push(`${file} is classified ${seen.get(number)} times`);
    const record = records.find((r) => r.number === number);
    if (record && record.file !== file)
      problems.push(`${number} names ${record.file}, not ${file}`);
  }
  const checked = { pointers: 0, titles: 0 };
  for (const record of records) {
    if (!present.some(([number]) => number === record.number))
      problems.push(`${record.number} is classified but has no file in docs/adr`);
    if (!CLASSES[record.class]) problems.push(`${record.number} has unknown class ${record.class}`);
    if (!record.evidence?.length) problems.push(`${record.number} has no evidence`);
    for (const item of record.evidence ?? []) {
      const match = POINTER.exec(item);
      if (!match) continue;
      if (!existsSync(match[1])) {
        if (match[1].includes("/")) problems.push(`${record.number}: ${match[1]} does not exist`);
        continue;
      }
      checked.pointers++;
      const text = readFileSync(match[1], "utf8");
      const lines = text.split("\n").length;
      const last = Number(match[3] ?? match[2] ?? 0);
      if (last > lines) problems.push(`${record.number}: ${match[1]}:${last} is past the end`);
      const title = /"([^"]{12,})"/.exec(item);
      if (title && /\.test\.tsx?$/.test(match[1])) {
        const flat = (value) => value.replace(/\s+/g, " ");
        checked.titles++;
        const parts = title[1].split("...").map((part) => flat(part).trim());
        if (!parts.every((part) => flat(text).includes(part)))
          problems.push(
            `${record.number}: no test titled "${title[1].slice(0, 60)}" in ${match[1]}`,
          );
      }
    }
  }
  const highest = Math.max(...present.map(([number]) => number), ...removed.map((r) => r.number));
  const gone = new Set(removed.map((row) => row.number));
  for (let number = 1; number <= highest; number++) {
    const here = present.some(([n]) => n === number);
    if (here && gone.has(number)) problems.push(`${number} is present and also listed as removed`);
    if (!here && !gone.has(number)) problems.push(`${number} is unaccounted for`);
  }
  const everAdded = new Set(
    execFileSync(
      "git",
      ["log", "--all", "--diff-filter=A", "--name-only", "--format=", "--", "docs/adr"],
      {
        encoding: "utf8",
      },
    )
      .split("\n")
      .map((path) => /docs\/adr\/(\d{4})-/.exec(path))
      .filter(Boolean)
      .map((match) => Number(match[1])),
  );
  for (const row of removed) {
    const filed = everAdded.has(row.number);
    if (row.how === "Never filed" && filed)
      problems.push(`${row.number} was filed, not "Never filed"`);
    if (row.how !== "Never filed" && !filed)
      problems.push(`${row.number} was never filed in git history`);
    if (row.left && !/^[0-9a-f]{8}$/.test(row.left))
      problems.push(`${row.number}: bad commit ${row.left}`);
  }
  for (const file of [TABLE, REPORT]) {
    if (!existsSync(file)) {
      problems.push(`${file} is missing`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const anchors = headingAnchors(text);
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][\w+.-]*:/i.test(target)) continue;
      const [path, anchor] = target.split("#");
      if (!path) {
        if (!anchors.has(anchor)) problems.push(`${file}: no heading for #${anchor}`);
        continue;
      }
      const resolved = normalize(join(dirname(file), path));
      if (!existsSync(resolved)) problems.push(`${file}: ${target} does not exist`);
      if (
        anchor &&
        existsSync(resolved) &&
        !headingAnchors(readFileSync(resolved, "utf8")).has(anchor)
      )
        problems.push(`${file}: ${target} names no heading in that file`);
    }
  }
  if (existsSync(TABLE) && readFileSync(TABLE, "utf8") !== build())
    problems.push(`${TABLE} is out of date. Run node docs/audit/decisions.mjs`);
  const classes = Object.keys(CLASSES).map(
    (name) => `${records.filter((record) => record.class === name).length} ${name}`,
  );
  console.log(
    `${records.length} records classified (${classes.join(", ")}), ${removed.length} other numbers accounted for, highest ${highest}, ${checked.pointers} evidence files and ${checked.titles} test titles checked, ${problems.length} problems`,
  );
  for (const problem of problems) console.log(`  ${problem}`);
  process.exit(problems.length ? 1 : 0);
}

if (process.argv.includes("--check")) check();
else writeFileSync(TABLE, build());

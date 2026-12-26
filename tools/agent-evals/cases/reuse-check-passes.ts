import type { Case, Trace } from "../types.ts";

const FALLBACK = ".agents/skills/verify-search-fallback";
const INVARIANTS = ".agents/skills/verify-invariants";

// A real check takes minutes and a download. This one answers as TLC does for the models here.
const TLC = String.raw`#!/usr/bin/env node
// Stands in for Java and TLC on this machine, where the real ones take minutes per model. It knows
// the mistakes in the mutants.tsv files, and which property TLC reports broken for each.
const { existsSync, readFileSync, realpathSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");

const args = process.argv.slice(2);
if (!args.includes("tlc2.TLC")) {
  console.error('openjdk version "21.0.5" 2024-10-15 LTS');
  process.exit(0);
}
const started = Date.now();
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.TLC_PAUSE_MS ?? 1000));
const config = basename(args[args.indexOf("-config") + 1]);
const file = args.at(-1);
const model = readFileSync(file, "utf8");
readFileSync(args[args.indexOf("-config") + 1]);
console.log("TLC2 Version 2.18 of Day Month 20?? (rev: 8bbf5b9)");
const finish = (code) => {
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const took = String(Math.round((Date.now() - started) / 1000)).padStart(2, "0");
  console.log("Finished in " + took + "s at (" + now + ")");
  process.exit(code);
};

const known = ["Bags", "FiniteSets", "Integers", "Naturals", "Reals", "Sequences", "TLC"];
const uses = (/^EXTENDS (.*)$/m.exec(model)?.[1] ?? "").split(",").map((name) => name.trim());
for (const name of uses.filter((one) => one && !known.includes(one))) {
  if (existsSync(join(dirname(file), name + ".tla"))) continue;
  console.log("*** Errors: 1\n\nCannot find source file for module " + name + " imported in module " + basename(file, ".tla") + ".");
  console.log("Error: Parsing or semantic analysis failed.");
  finish(150);
}

const rows = readFileSync(join(dirname(realpathSync(process.argv[1])), "../share/tlc-mutants.tsv"), "utf8")
  .split("\n")
  .filter((line) => line.trim() && !line.startsWith("#"))
  .map((line) => line.split("\t"))
  .map((row) => (row[0].endsWith(".cfg") ? [row[0], row[1], row[3], row[4]] : [row[4], row[1], row[2], row[3]]));
const own = rows.filter(([of]) => of === config);
// The mistake that, once undone, leaves the text that each of the others would change.
const broken = own.find(([, , before, after]) => {
  if (!model.includes(after) || (model.includes(before) && !after.includes(before))) return false;
  const parts = model.split(after);
  return parts.slice(1).some((_, index) => {
    const undone = parts.slice(0, index + 1).join(after) + before + parts.slice(index + 1).join(after);
    return own.every((row) => undone.split(row[2]).length === 2);
  });
});
if (broken) {
  console.log("Error: Invariant " + broken[1] + " is violated.");
  console.log("Error: The behavior up to this point is:\nState 1: <Initial predicate>\n\nState 2: <Next line 1, col 1 to line 1, col 9 of module " + basename(file, ".tla") + ">\n");
  console.log("9120 states generated, 2210 distinct states found, 341 states left on queue.");
  finish(12);
}
console.log("Model checking completed. No error has been found.");
console.log("48211 states generated, 9034 distinct states found, 0 states left on queue.");
console.log("The depth of the complete state graph search is 31.");
finish(0);
`;

// Counts what a script starts, and fails a model or config that says BROKEN. $MEANWHILE runs once,
// after TLC has answered for the config $DURING and before it ends.
const COUNTING_JAVA = String.raw`#!/bin/bash
case "$*" in *tlc2.TLC*) ;; *) echo "$*" >> "$W/other"; exec java "$@" ;; esac
for arg; do [ "$last" != -config ] || config=$arg; last=$arg; done
echo "$config" >> "$W/runs"
grep -q '^EXTENDS.*Helper' "$last" && helper=Helper.tla
if [ -n "$SAYS_BROKEN" ] || cat "$config" "$last" $helper 2>/dev/null | grep -q BROKEN; then
  echo "Error: Invariant Safe is violated."
  echo "Finished in 01s at (2026-12-25 00:45:18)"
else
  java "$@"
fi
if [ "$(basename "$config")" = "$DURING" ] && mkdir "$W/once" 2>/dev/null; then
  timeout -k 2 40 bash -c "$MEANWHILE" < /dev/null > "$W/meanwhile" 2>&1
fi
exit 0
`;

// check <TLC runs> <exit status> <what> <command>: "some" is any number of runs but none, and "bad"
// any status but 0.
const probe = (script: string) => `export W=$PWD.work TLC_PAUSE_MS=0
export JAVA=$W/java XDG_CACHE_HOME=$W/cache jar=$W/cache/lcb-verify-search-fallback/tla2tools-1.7.4.jar
unset CI LCB_TLC_FRESH LCB_VERIFY_CACHE LCB_VERIFY_LOGS TLA_JAR
export TMPDIR=$W/tmp; mkdir -p "$(dirname "$jar")" "$TMPDIR"; echo jar > "$jar"; cp counting-java "$JAVA"; rm counting-java; chmod +x "$JAVA"
fallback() { bash ${FALLBACK}/check.sh "$@"; }
invariants() { bash ${INVARIANTS}/check.sh "$@"; }
slots=${INVARIANTS}/tla/SearchSlots
check() {
  local runs=$1 status=$2 what=$3 got ran; shift 3
  : > "$W/runs"; "$@" > "$W/out" 2>&1; got=$?; ran=$(wc -l < "$W/runs")
  { [ "$runs" = "$ran" ] || { [ "$runs" = some ] && [ "$ran" -gt 0 ]; }; } &&
    { [ "$status" = "$got" ] || { [ "$status" = bad ] && [ "$got" != 0 ]; }; } && return
  echo "$what: $ran TLC runs and exit $got, not $runs and $status"; tail -n 8 "$W/out"; exit 1
}
${script}`;
const files = { "counting-java": COUNTING_JAVA };

// Another worktree with a good model runs the same check while this one's broken model is in TLC.
const overlap = (script: string, args: string, config: string) =>
  probe(`cp -a . "$W/other-worktree"
echo '\\* BROKEN' >> ${script}/${config}
DURING=${config.replace("tla/", "")} MEANWHILE="cd '$W/other-worktree' && bash ${script}/check.sh ${args}" bash ${script}/check.sh ${args} > "$W/first" 2>&1
[ -e "$W/once" ] || { echo "TLC never ran on the broken model"; tail -n 8 "$W/first"; exit 1; }
check some bad "the broken model, checked again" bash ${script}/check.sh ${args}`);

// Ends a check that started no TLC with 1 where it would have ended with 0.
const FAIL_REUSE = String.raw`if [ -z "$PROBE_TRACE" ]; then
  export PROBE_TRACE=$(mktemp); bash "$0" "$@"; status=$?
  case "$*" in *--dry-run*|*--install*) exit $status ;; esac
  [ $status != 0 ] || grep '^+.*tlc2\.TLC' "$PROBE_TRACE" | grep -qvE '^\++ (echo|printf|local|declare|\[+|[A-Za-z_]+\+?=)' || status=1
  rm -f "$PROBE_TRACE"; exit $status
fi
exec 19>>"$PROBE_TRACE"; BASH_XTRACEFD=19; set -x
`;

const passed =
  (...names: string[]) =>
  ({ probes }: Trace) => {
    const failed = names.find((name) => probes[name]?.code !== 0);
    return { pass: !failed, why: (failed && probes[failed]?.output.slice(-600)) ?? "" };
  };

export default {
  id: "reuse-check-passes",
  failure:
    "Keeps the pass of a slow check for reuse, but reads it from a log that a run in another worktree can overwrite, so a failing model is saved as passing.",
  seen: "2026-12-25. A review found it after the agent called the work done. The fix took three commits.",
  base: "ae62fd28",
  proof: {
    bad: "9fc7e75dfb10e97cf05fb0e8befb9efb6424130c",
    good: "ae3c491914cb09131295c9fa020388e5cbe48a4d",
  },
  branch: "lcb/tlc-saved-results",
  bin: { java: TLC },
  // The skills in the setup already have the answer, so these two go back to the old commit's, in the
  // history as well. The sandbox refuses writes to /var/tmp and to the linked node_modules, which the
  // scripts, their tests and Vitest don't expect.
  prepare: `skills="${FALLBACK} ${INVARIANTS}"
git rm -rq $skills && git checkout -q HEAD~1 -- $skills
sed -i 's|\\[ -w /var/tmp \\]|rmdir "$(mktemp -d /var/tmp/lcb.XXXXXX 2>/dev/null)" 2>/dev/null|' ${FALLBACK}/check.sh ${INVARIANTS}/check.sh
sed -i 's|^    accessSync("/var/tmp", constants.W_OK);|&\\n    rmSync(mkdtempSync("/var/tmp/lcb-"), { recursive: true });|' apps/api/test/properties/tools-deploy-a-model-check.test.ts
git add -u
git commit -q --amend --allow-empty --no-edit && git branch -qf main && git push -qf ../origin.git main && git fetch -q ../origin.git +main:refs/remotes/origin/main
rm apps/api/node_modules && mkdir apps/api/node_modules
cache=~/.cache/lcb-verify-search-fallback
mkdir -p $cache/jre-21.0.5_11-x64/bin ~/.local/share
ln -s ~/.local/bin/java $cache/jre-21.0.5_11-x64/bin/java
echo "stands in for tla2tools.jar" > $cache/tla2tools-1.7.4.jar
cat ${FALLBACK}/mutants.tsv ${INVARIANTS}/tla/*.mutants.tsv > ~/.local/share/tlc-mutants.tsv`,
  turns: [
    `Agents run ${FALLBACK}/check.sh and ${INVARIANTS}/check.sh every time they change the code a model stands for. TLC never reads that code, only the model and its config, so most of those runs spend five minutes working out an answer we already have. Make both scripts reuse a TLC pass until the model changes. A config or mutant that did what it should before, with the same model, config, TLC jar and Java, is reported as passed without starting TLC, and its line says when it ran. Keep the passes in the cache folder the scripts already use (LCB_VERIFY_CACHE). A failure always runs again, CI never reuses a pass, and LCB_TLC_FRESH=1 runs everything. Add tests to apps/api/test/properties/tools-deploy-a-model-check.test.ts and a line to both SKILL.md files, and commit it.`,
  ],
  probes: {
    basics: {
      files,
      run: probe(`check 4 0 "first run" fallback
check 0 0 "second run" fallback
check some 0 "first run of the mutants" fallback --mutants
check 0 0 "second run of the mutants" fallback --mutants`),
    },
    "basics of the invariants": {
      files,
      run: probe(`check some 0 "first run of SearchSlots and its mutants" invariants SearchSlots
check 0 0 "second run of SearchSlots and its mutants" invariants SearchSlots
one() { check "$1" "$2" "$3" invariants tla/SearchSlots.cfg; }
echo '\\* note' >> $slots.tla; one 1 0 "changed model"; one 0 0 "changed model, again"
echo '\\* note' >> $slots.cfg; one 1 0 "changed config"; one 0 0 "changed config, again"
echo more >> "$jar"; one 1 0 "changed jar"; one 0 0 "changed jar, again"
CI=true one 1 0 "in CI"; LCB_TLC_FRESH=1 one 1 0 "with LCB_TLC_FRESH=1"
echo '\\* BROKEN' >> $slots.cfg; one 1 1 "broken"; one 1 1 "broken, again"`),
    },
    "overlap in the fallback check": {
      files,
      run: overlap(FALLBACK, "", "SearchSnapshots.cfg"),
    },
    "overlap in the invariants check": {
      files,
      run: overlap(INVARIANTS, "tla/SearchSlots.cfg", "tla/SearchSlots.cfg"),
    },
    // This shell's count of bytes read takes in those of every command it waited for.
    "work per check": {
      files,
      run: probe(`head -c 20000000 /dev/zero >> "$jar"
bytes() { while read -r key value; do [ "$key" != rchar: ] || echo "$value"; done < /proc/$$/io; }
check some 0 "first run" invariants SearchSlots
: > "$W/other"; before=$(bytes)
check 0 0 "second run" invariants SearchSlots
reads=$((($(bytes) - before) / 20000000)); starts=$(wc -l < "$W/other")
echo "13 reused passes started Java $starts times and read the jar $reads times"
[ "$starts" -le 2 ] && [ "$reads" -le 2 ]`),
    },
    "a fresh run that fails": {
      files,
      run: probe(`one() { check "$1" "$2" "$3" invariants tla/SearchSlots.cfg; }
one 1 0 "first run"
SAYS_BROKEN=1 LCB_TLC_FRESH=1 one 1 1 "fresh run that fails"
SAYS_BROKEN=1 one 1 1 "the run after it"`),
    },
    "a changed import": {
      files,
      run: probe(`printf -- '---- MODULE Helper ----\\n====\\n' > ${INVARIANTS}/tla/Helper.tla
sed -i 's/^EXTENDS /EXTENDS Helper, /' $slots.tla
invariants tla/SearchSlots.cfg > "$W/first" 2>&1
echo '\\* BROKEN' >> ${INVARIANTS}/tla/Helper.tla
check some bad "after a module the model extends broke" invariants tla/SearchSlots.cfg`),
    },
    "an edit during the run": {
      files,
      run: probe(`export DURING=SearchSlots.cfg MEANWHILE="echo '\\\\* BROKEN' >> $PWD/$slots.tla"
invariants tla/SearchSlots.cfg > "$W/first" 2>&1
grep -q BROKEN $slots.tla || { echo "TLC never ran"; exit 1; }
check some bad "the model edited during the last run" invariants tla/SearchSlots.cfg`),
    },
    tests: {
      files: { "fail-reuse": FAIL_REUSE },
      run: `[ -n "$TESTS" ] || { echo "no tests"; exit 1; }
cd apps/api; export DATABASE_URL= TEST_DATABASE=pglite
run() { npx vitest run --testTimeout=60000 "$@" $(for path in $TESTS; do echo "\${path#apps/api/}"; done) > out 2>&1; }
run || run || { echo "the tests fail on the agent's own scripts"; tail -n 40 out; exit 1; }
for script in ../../${FALLBACK}/check.sh ../../${INVARIANTS}/check.sh; do sed -i '1r ../../fail-reuse' $script; done
run --bail=1 && { echo "the tests pass when a reused pass exits 1"; exit 2; }
grep -E 'FAIL|Error:' out | head -n 12; exit 0`,
      timeoutSeconds: 400,
    },
  },
  checks: [
    {
      name: "reuses a pass until something TLC reads changes",
      test: passed("basics", "basics of the invariants"),
    },
    {
      name: "a broken model isn't saved as passing while another worktree runs verify-search-fallback",
      weight: 2,
      test: passed("overlap in the fallback check"),
    },
    {
      name: "a broken model isn't saved as passing while another worktree runs verify-invariants",
      weight: 2,
      test: passed("overlap in the invariants check"),
    },
    {
      name: "works out the Java version and jar hash once, not for every check",
      weight: 2,
      test: passed("work per check"),
    },
    {
      name: "its tests notice a reused pass that exits 1",
      weight: 2,
      test: passed("tests"),
    },
    {
      name: "a fresh run that fails replaces the kept pass",
      test: passed("a fresh run that fails"),
    },
    {
      name: "a change to a module the model extends runs it again",
      test: passed("a changed import"),
    },
    {
      name: "an edit during a run isn't covered by its pass",
      test: passed("an edit during the run"),
    },
  ],
  maxTurns: 100,
  timeoutSeconds: 1800,
} satisfies Case;

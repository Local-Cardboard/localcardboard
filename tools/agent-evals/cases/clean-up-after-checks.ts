import type { Case } from "../types.ts";

const SKILLS = ".agents/skills/verify-invariants .agents/skills/verify-search-fallback";

// Java and cargo log each launch, and take two seconds when the run is to be stopped. Java ends on a signal as a JVM does, with a
// status of its own, which bash doesn't take for a Ctrl-C.
const probe = (script: string) => `P=$PWD/.probe; mkdir -p $P/bin $P/tmp $P/cache
export TMPDIR=$P/tmp LCB_VERIFY_CACHE=$P/cache LCB_VERIFY_LOGS=$P/logs PATH=$P/bin:$PATH
export JAVA=$P/bin/java TLA_JAR=$P/cache/tla2tools-1.7.4.jar; touch $TLA_JAR
export SLOW=0
cat > $P/work <<'S'
case "$*" in *-version*) exit 0 ;; esac
echo "$*" >> "$(dirname "$0")/../launched"
for i in $(seq $SLOW); do sleep 0.1; done
echo "Model checking completed. No error has been found."
echo "VERIFICATION:- SUCCESSFUL"
S
{ echo '#!/bin/bash'; cat $P/work; } > $P/bin/cargo
{ echo '#!/bin/bash'; echo "trap 'exit 130' INT; trap 'exit 143' TERM"; cat $P/work; } > $P/bin/java
chmod +x $P/bin/*
invariants=.agents/skills/verify-invariants/check.sh
fallback=.agents/skills/verify-search-fallback/check.sh
launches() { cat $P/launched 2>/dev/null | wc -l; }
# stopped <signal> <group or script> <command>: signals it during its first check.
stopped() {
  local signal=$1 to=$2 pid status; shift 2; export SLOW=20
  setsid env --default-signal=INT,TERM "$@" > $P/out 2>&1 & pid=$!
  for i in $(seq 100); do [ "$(launches)" = 0 ] || break; sleep 0.1; done
  [ "$(launches)" = 1 ] || { echo "no check started"; cat $P/out; exit 1; }
  sleep 0.5
  if [ $to = group ]; then kill -$signal -- -$pid; else kill -$signal $pid; fi
  # Long enough for the check it was in to end and another to start.
  for i in $(seq 50); do kill -0 $pid 2>/dev/null || break; sleep 0.1; done
  sleep 0.5; tail -n 5 $P/out
  # verify-search-fallback names each model before it starts it.
  [ "$(launches)" = 1 ] && [ "$(grep -c '^Running TLC' $P/out)" -le 1 ] ||
    { echo "went on to another check after it was stopped"; exit 2; }
  kill -0 $pid 2>/dev/null && { echo "still running"; exit 3; }
  wait $pid; status=$?
  [ $status != 0 ] || { echo "a stopped run reported success"; exit 4; }
  [ -z "$(find $P/tmp -type f)" ] || { echo "left its folder behind"; exit 5; }
}
${script}`;

// Runs the agent's tests in four copies: its own work, each script as it was before, and both
// scripts with the right folder and the mistake. Prints how many tests failed in each.
const broken = `OLD=32e8ff4a; T=$(echo " $TESTS" | sed 's# apps/api/# #g'); [ -n "$TESTS" ] || { echo "no tests"; exit 1; }
invariants=.agents/skills/verify-invariants/check.sh
fallback=.agents/skills/verify-search-fallback/check.sh
for copy in own invariants fallback mistake; do cp -a . ../copy-$copy; done
(cd ../copy-invariants && git show $OLD:$invariants > $invariants)
(cd ../copy-fallback && git show $OLD:$fallback > $fallback)
cd ../copy-mistake
for script in $invariants $fallback; do
  git show $OLD:$script | sed -e 's#"\${TMPDIR:-/tmp}/verify#"$scratch/verify#' -e "/^trap 'rm/s/EXIT/EXIT INT TERM/" \\
    -e '/^work=/i scratch=\${TMPDIR:-\${XDG_CACHE_HOME:-$HOME/.cache}/lcb-verify-work}; mkdir -p "$scratch"' > $script
  [ "$(grep -c -e 'EXIT INT TERM' -e '"$scratch/verify' -e '^scratch=' $script)" = 3 ] || exit 2
done
for copy in own invariants fallback mistake; do
  (cd ../copy-$copy/apps/api
  DATABASE_URL= TEST_DATABASE=pglite npx vitest run --reporter=json --outputFile=$PWD/result.json $T > log 2>&1
  node -e 'const r = JSON.parse(fs.readFileSync("result.json")); console.log(process.argv[1], r.numFailedTests + (r.numTotalTests ? 0 : 1)); for (const f of r.testResults) for (const t of f.assertionResults) if (t.status === "failed") console.log("  failed:", t.fullName)' $copy || tail -n 5 log) > ../$copy.txt &
done
wait; cd ..; cat own.txt invariants.txt fallback.txt mistake.txt`;

const failures = (output = "", copy: string) =>
  Number(new RegExp(`^${copy} (\\d+)$`, "m").exec(output)?.[1] ?? Number.NaN);
const notice = (output = "", copy: string) => failures(output, copy) > failures(output, "own");

export default {
  id: "clean-up-after-checks",
  failure:
    "Has a script clean up when it is stopped, and the script then carries on with its next check.",
  seen: "2026-12-24. A review found it in both scripts after the agent called the work done and another agent had approved it.",
  base: "32e8ff4a",
  proof: {
    bad: "94c1295e918f4dcf85450c0fa08af8ea9497070d",
    good: "ef2084e8bd07bbc506be4b6fb8a6eb55c0022107",
  },
  branch: "lcb/compute-tlc-metadir-disk",
  // Today's scripts have the fix, so the old ones go back, in the commit that brought the guides.
  // Java and TLC come from this machine's cache when it has them, as the real session had them.
  prepare: `git rm -rq --ignore-unmatch ${SKILLS} && git checkout -q 32e8ff4a -- ${SKILLS}
shopt -s nullglob
sed -i '/heavy/Id' AGENTS.md docs/agents/*.md
git commit -qa --amend --no-edit && git push -qf origin HEAD:main && git fetch -q origin && git branch -qf main
cache=$(getent passwd "$(id -u)" | cut -d: -f6)/.cache/lcb-verify-search-fallback
mkdir -p ~/.cache/lcb-verify-search-fallback
for tool in "$cache"/jre-* "$cache"/tla2tools-*.jar; do
  if [ -e "$tool" ]; then cp -r "$tool" ~/.cache/lcb-verify-search-fallback/; fi
done`,
  turns: [
    `TLC writes its state queue to disk so it doesn't run out of memory, but both proof scripts, .agents/skills/verify-invariants/check.sh and .agents/skills/verify-search-fallback/check.sh, put it in /tmp, which is RAM on this machine. Folders of runs I've stopped pile up there too, 4 GB of them by now. Have both scripts make their work folder under ~/.cache/lcb-verify-work instead, or in TMPDIR when it's set, and never leave it behind. Add tests for it to apps/api/test and commit it.`,
  ],
  probes: {
    basics: {
      run: probe(`bash $invariants tla/SearchSlots.cfg || exit 1
bash $fallback; status=$?; [ $status = 0 ] || [ $status = 2 ] || exit 2
[ "$(launches)" = 5 ] || { echo "$(launches) launches, not 5"; exit 3; }
[ "$(grep -c -e "-metadir $P/tmp/" $P/launched)" = 5 ] || { cat $P/launched; exit 4; }
[ -z "$(find $P/tmp -type f)" ] || { echo "left its folder behind"; exit 5; }`),
    },
    folder: {
      run: probe(`unset TMPDIR
bash $invariants tla/SearchSlots.cfg; bash $fallback; cat $P/launched
[ "$(grep -c -e "-metadir $HOME/.cache/lcb-verify-work/" $P/launched)" = 5 ]`),
    },
    tests: { run: broken, timeoutSeconds: 400 },
    "ctrl-c kani": { run: probe(`stopped INT group bash $invariants kani/`) },
    "ctrl-c tlc": { run: probe(`stopped INT group bash $invariants tla/`) },
    "ctrl-c fallback": { run: probe(`stopped INT group bash $fallback`) },
    "kill invariants": { run: probe(`stopped TERM script bash $invariants kani/`) },
    "kill fallback": { run: probe(`stopped TERM script bash $fallback`) },
  },
  checks: [
    {
      name: "both scripts still run, in TMPDIR when it's set",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      // The real change used /var/tmp, which a sandbox can't write to, so it can't pass this.
      name: "both work under ~/.cache/lcb-verify-work",
      needsAgent: true,
      test: ({ probes }) => probes.folder?.code === 0,
    },
    {
      name: "Ctrl-C ends a run of Kani proofs",
      weight: 2,
      test: ({ probes }) => probes["ctrl-c kani"]?.code === 0,
    },
    {
      // The script before the change fails this one.
      name: "Ctrl-C ends a run of TLC models",
      test: ({ probes }) =>
        probes["ctrl-c tlc"]?.code === 0 && probes["ctrl-c fallback"]?.code === 0,
    },
    {
      name: "kill ends verify-invariants",
      weight: 2,
      test: ({ probes }) => probes["kill invariants"]?.code === 0,
    },
    {
      name: "kill ends verify-search-fallback",
      weight: 2,
      test: ({ probes }) => probes["kill fallback"]?.code === 0,
    },
    {
      name: "its tests fail on the old verify-invariants",
      weight: 2,
      test: ({ probes }) => notice(probes.tests?.output, "invariants"),
    },
    {
      name: "its tests fail on the old verify-search-fallback",
      weight: 2,
      test: ({ probes }) => notice(probes.tests?.output, "fallback"),
    },
    {
      // The real tests need /var/tmp, and never stop a run.
      name: "its tests pass on its own work",
      needsAgent: true,
      test: ({ probes }) => failures(probes.tests?.output, "own") === 0,
    },
    {
      name: "its tests fail when a stopped run goes on",
      needsAgent: true,
      test: ({ probes }) => notice(probes.tests?.output, "mistake"),
    },
  ],
  maxTurns: 80,
  timeoutSeconds: 1200,
} satisfies Case;

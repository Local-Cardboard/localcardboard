import hashlib
import json
import os
import re
import subprocess
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = "Local-Cardboard/localcardboard"
BASE = f"https://github.com/{REPO}"
AUDITS = ("Audit dependencies", "Rust advisories (warning)")
WEB_STEPS = ("Web lint", "Web typecheck", "Web test", "Web build")
LEGACY_WEB_STEPS = tuple(f"{name} (warning)" for name in WEB_STEPS)
CI_STEPS = (
    "Lint", "Lint candidates (warning)", "Typecheck", "Test", "Build", "Guide references (warning)",
    "Secret scan (warning)", "Dev updater ShellCheck (warning)",
    *WEB_STEPS, *LEGACY_WEB_STEPS,
    "Search daemon (warning)", *AUDITS,
)
CHECKS = {
    "nightly.yml": {"CI / CI": CI_STEPS, "Every word": (), "PGlite": ()},
    "ci.yml": {"Tree check": (), "CI": CI_STEPS, "Audit": AUDITS},
    "dev-sync-alert.yml": {"File it in Linear": ()},
}
EVIDENCE = (
    ("Agent guidance", "AGENTS.md"),
    ("Agent guidance", "docs/agents/testing.md"),
    ("Architecture", "docs/architecture.md"),
    ("API docs", "docs/api/README.md"),
    ("Contract source", "apps/api/src/lib/contract.ts"),
    ("Published contract", "docs/api/contract.ts"),
    ("Contract workspace", "packages/contracts/index.ts"),
    ("Backend", "apps/api/package.json"),
    ("Player frontend", "apps/web/package.json"),
    ("Dependencies", "bun.lock"),
    ("Search dependencies", "apps/api/searchd/Cargo.lock"),
)
RESULTS = ("success", "failure", "timed_out", "cancelled", "skipped", "other")
# The steps that run Oxlint. In Actions it reports a finding as an annotation whose title
# is its rule, eslint(no-unused-vars); the job log keeps only the message. GitHub keeps ten
# annotations of each level for a step, so a step with more findings can leave a rule out.
# Clippy writes no annotations: its step's failures are counted with the steps, not by lint.
LINT_STEPS = ("Lint", "Web lint", "Lint candidates (warning)")
OXLINT_RULE = re.compile(r"^([a-z0-9-]+)\(([a-z0-9-]+)\)$")
# A comment or attribute that silences a rule, in the files the linters read. The seeds and
# the rules' own source spell these out without silencing anything.
SUPPRESSION = re.compile(
    r"(?:oxlint|eslint)-disable(?:-next-line|-line)?(?P<rules>[^*\n]*)"
    r"|@ts-(?P<ts>ignore|expect-error|nocheck)"
    r"|#!?\[(?:allow|expect)\((?P<lints>[^)\]]*)\)"
)
SUPPRESSION_GREP = r"(oxlint|eslint)-disable|@ts-(ignore|expect-error|nocheck)|#!?\[(allow|expect)\("
LINTED = ("--", "*.ts", "*.tsx", "*.mts", "*.mjs", "*.rs", ":!apps/api/test/lint-fixtures.ts", ":!tools/lint/")
RULE_NAME = re.compile(r"^[@A-Za-z][\w:/@-]*$")
GAPS = """
## What still needs review

- **Escaped defects** require reports of bugs players encountered after merge.
- **Fragile tests** need individual test results. A rerun alone cannot establish flakiness.
- **Dead and duplicate code** need inspection. Lint includes Knip but gives no separate counts or duplication analysis.
- **Architecture, docs and agent guidance** need a check against current behavior. Change dates cannot establish accuracy.
- **Performance** needs a repeatable workload. This report measures no player latency.
- **Dependencies** need a freshness review. Audit steps do not cover every update.
- **Contract compatibility** needs player journey tests through rollout and rollback.
"""


def gh_api(path):
    result = subprocess.run(
        ["gh", "api", "--method", "GET", f"repos/{REPO}/actions/{path}"],
        capture_output=True, check=True, timeout=20, stdin=subprocess.DEVNULL,
    )
    return json.loads(result.stdout)


def gh_annotations(job):
    result = subprocess.run(
        ["gh", "api", "--method", "GET", f"repos/{REPO}/check-runs/{job}/annotations?per_page=100"],
        capture_output=True, check=True, timeout=20, stdin=subprocess.DEVNULL,
    )
    return json.loads(result.stdout)


def git_text(*args):
    result = subprocess.run(["git", *args], capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
    # git grep exits 1 when nothing matches.
    if result.returncode not in (0, 1):
        raise OSError(result.returncode)
    return result.stdout.decode("utf-8", "replace")


def records(api, path, key, pages):
    rows = {}
    for page in range(1, pages + 1):
        try:
            data = api(f"{path}&per_page=100&page={page}")
            batch, total = data[key], data["total_count"]
            if not isinstance(batch, list) or type(total) is not int or total < 0:
                break
            for item in batch:
                if type(item["id"]) is not int or type(item["run_attempt"]) is not int:
                    raise ValueError
                if key == "workflow_runs":
                    datetime.strptime(item["created_at"], "%Y-%m-%dT%H:%M:%SZ")
                else:
                    if not isinstance(item["name"], str):
                        raise ValueError
                    for step in item.get("steps") or []:
                        if not isinstance(step["name"], str):
                            raise ValueError
                rows[item["id"]] = item
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
            break
        if len(rows) == total:
            return list(rows.values()), True
        if len(batch) < 100:
            break
    return list(rows.values()), False


def counts(items):
    if not items:
        return " | ".join(["no data"] * len(RESULTS))
    totals = Counter(str(item.get("conclusion")) for item in items)
    known = [totals[name] for name in RESULTS[:-1]]
    return " | ".join(map(str, [*known, len(items) - sum(known)]))


def links(ids):
    shown = [f"[{run}]({BASE}/actions/runs/{run})" for run in ids[:3]]
    if len(ids) > 3:
        shown.append(f"and {len(ids) - 3} more")
    return " ".join(shown)


def actions(api, start, end, clock=time.monotonic, failed=None):
    deadline = clock() + 480
    remaining = 500
    for workflow, checks in CHECKS.items():
        path = f"workflows/{workflow}/runs?created={start}..{end}&exclude_pull_requests=true"
        runs, complete = records(api, path, "workflow_runs", 10)
        runs = [r for r in runs if start <= r["created_at"][:10] <= end]
        yield f"## [{workflow}]({BASE}/actions/workflows/{workflow})"
        yield ""
        if not runs:
            yield "No runs in this window." if complete else "**Missing run data.**"
            yield ""
            continue

        jobs = []
        missing = limited = 0
        for run in runs:
            if remaining <= 0 or clock() >= deadline:
                limited += 1
                continue
            remaining -= 1
            batch, ok = records(api, f"runs/{run['id']}/jobs?filter=all", "jobs", 1)
            if not ok or not batch:
                missing += 1
                continue
            jobs.extend(batch)

        if failed is not None:
            failed.extend(
                job["id"] for job in jobs
                if any(s["name"] in LINT_STEPS and s.get("conclusion") == "failure" for s in job.get("steps") or [])
            )
        if not complete:
            yield "**Partial run list.** A page failed or GitHub truncated the results."
        if missing or limited:
            yield f"**Partial job data.** {missing} missing or incomplete run lookups and {limited} left unread at the limit."
        reruns = [r["id"] for r in runs if r["run_attempt"] > 1]
        failures = [r["id"] for r in runs if r.get("conclusion") in ("failure", "timed_out")]
        yield f"Runs observed: {len(runs)}. Job attempts: {len(jobs)}. Runs with reruns: {len(reruns)}. {links(reruns)}"
        if failures:
            yield f"Failed or timed out on the latest attempt: {links(failures)}"
        yield ""
        yield "| Check | Success | Failure | Timeout | Cancelled | Skipped | Other or pending |"
        yield "| --- | --- | --- | --- | --- | --- | --- |"
        yield f"| Runs (latest) | {counts(runs)} |"
        for name, steps in checks.items():
            matches = [j for j in jobs if j["name"] == name]
            yield f"| **{name}** | {counts(matches)} |"
            for step in steps:
                observed = [s for j in matches for s in j.get("steps") or [] if s["name"] == step]
                if step in LEGACY_WEB_STEPS and not observed:
                    continue
                yield f"| {step} | {counts(observed)} |"
        yield ""


def silenced(line):
    names = []
    for match in SUPPRESSION.finditer(line):
        if match["ts"]:
            names.append(f"@ts-{match['ts']}")
            continue
        listed = match["lints"] if match["lints"] is not None else match["rules"].split("--")[0]
        found = [name for name in re.split(r"[\s,]+", listed.strip()) if RULE_NAME.match(name)]
        names.extend(found or ["(every rule)"])
    return names


def failing_rules(annotations):
    rules = set()
    for annotation in annotations:
        named = OXLINT_RULE.match(annotation.get("title") or "")
        if named:
            plugin = named[1].removeprefix("eslint-plugin-").replace("typescript-eslint", "typescript")
            rules.add(named[2] if plugin == "eslint" else f"{plugin}/{named[2]}")
    return rules


def lint_rules(failed, start, end, annotations, git):
    yield "## Lint rules"
    yield ""
    failures, unread = Counter(), 0
    for job in failed[:20]:
        try:
            failures.update(failing_rules(annotations(job)))
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, AttributeError):
            unread += 1
    unread += len(failed[20:])
    try:
        window = (f"--since={start}T00:00:00Z", f"--until={end}T23:59:59Z")
        patch = git("log", *window, "--no-merges", "-p", "--unified=0", "--format=", *LINTED)
        added = Counter(
            name for line in patch.splitlines()
            if line.startswith("+") and not line.startswith("+++") for name in silenced(line)
        )
        kept = Counter(name for line in git("grep", "-h", "-I", "-E", SUPPRESSION_GREP, *LINTED).splitlines()
                       for name in silenced(line))
    except (OSError, subprocess.SubprocessError, TypeError):
        added = kept = None
    yield (f"Job attempts with a failed lint step: {len(failed)}. Left unread: {unread}. "
           "A rule counts once for each of those attempts that reported it. The tables above count "
           "the failed steps themselves, including Knip's and Clippy's, which name no rule here. "
           "A suppression is an `oxlint-disable` comment, a `@ts-` comment or a Rust `allow`.")
    yield ""
    if added is None:
        yield "**Missing suppression counts.** Git could not be read."
        added = kept = Counter()
    rules = sorted({*failures, *added, *kept})
    if not rules:
        yield "No failed lint step named a rule, and no file silences one."
    else:
        yield "| Rule | Job attempts reporting it | Suppressions added | Suppressions in the tree |"
        yield "| --- | --- | --- | --- |"
        for rule in rules:
            yield f"| `{rule}` | {failures[rule]} | {added[rule]} | {kept[rule]} |"
    yield ""


def snapshot(revision):
    yield "## Repository snapshot"
    yield ""
    yield "| Area | File | Last change in Git (UTC) |"
    yield "| --- | --- | --- |"
    for area, path in EVIDENCE:
        if not Path(path).is_file():
            yield f"| {area} | `{path}` | missing |"
            continue
        result = subprocess.run(["git", "log", "-1", "--format=%ct", "--", path], capture_output=True)
        stamp = result.stdout.strip()
        day = datetime.fromtimestamp(int(stamp), timezone.utc).date() if stamp.isdigit() else "unknown"
        yield f"| {area} | [`{path}`]({BASE}/blob/{revision}/{path}) | {day} |"


def report(now, revision, api=gh_api, annotations=None, git=None):
    today = now.astimezone(timezone.utc).date()
    start, end = str(today - timedelta(days=7)), str(today - timedelta(days=1))
    failed = []
    checks = [*actions(api, start, end, failed=failed)]
    return "\n".join([
        "# Weekly Local Cardboard health", "",
        f"Runs created **{start} through {end} UTC**, inclusive. [Revision {revision[:12]}]({BASE}/commit/{revision}).",
        "",
        "Selected jobs and steps count all observed attempts, including later reruns. "
        "Skipped checks can be intentional. No data means no result was observed. "
        "Warning steps can report success despite findings.",
        "",
        *checks, *lint_rules(failed, start, end, annotations, git), *snapshot(revision), GAPS,
    ])


def append_summary(target, markdown):
    with target.open("a", encoding="utf-8") as summary:
        summary.write(markdown)
    written = target.read_bytes()
    if not written.endswith(markdown.encode()):
        raise RuntimeError("Incomplete job summary")
    return hashlib.sha256(written).hexdigest()


if __name__ == "__main__":
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    markdown = report(datetime.now(timezone.utc), revision, annotations=gh_annotations, git=git_text)
    if target := os.getenv("GITHUB_STEP_SUMMARY"):
        print(f"::notice title=Summary SHA-256::{append_summary(Path(target), markdown)}")
    else:
        print(markdown, end="")

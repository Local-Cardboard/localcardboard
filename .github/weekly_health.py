import hashlib
import json
import os
import subprocess
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = "Local-Cardboard/localcardboard"
BASE = f"https://github.com/{REPO}"
AUDITS = ("Audit dependencies", "Rust advisories (warning)")
WEB_STEPS = ("Web lint", "Web typecheck", "Web test", "Web build")
# Names from before these steps blocked merges. Older runs still have them.
LEGACY_WEB_STEPS = tuple(f"{name} (warning)" for name in WEB_STEPS)
LEGACY_STEPS = (*LEGACY_WEB_STEPS, "Search daemon (warning)")
CI_JOBS = {
    "Checks": (
        "Show live main CI", "Lint", "Typecheck", "Build", "Guide references (warning)",
        "Secret scan (warning)", "Dev updater ShellCheck (warning)",
        *WEB_STEPS, *LEGACY_WEB_STEPS, *AUDITS,
    ),
    "Search daemon": ("Search daemon", "Search daemon (warning)"),
    **{
        f"Tests ({shard} of 4)": ("Build the search daemon (warning)", "Test")
        for shard in (1, 2, 3, 4)
    },
    "CI": (),
}
CHECKS = {
    "nightly.yml": {
        **{f"CI / {name}": steps for name, steps in CI_JOBS.items()},
        "Every word": (), "PGlite": (),
    },
    "proofs.yml": dict.fromkeys((
        *(f"API proofs ({shard} of 3)" for shard in (1, 2, 3)), "Website proofs",
        "Search daemon proofs", "Z3", "TLA+ (1 of 2)", "TLA+ (2 of 2)",
        "Kani (1 of 2)", "Kani (2 of 2)",
    ), ()),
    "ci.yml": {"Tree check": (), **CI_JOBS, "Audit": AUDITS},
    "daemon-cache.yml": {"Build the search daemon": ()},
    "dev-sync-alert.yml": {"File it in Linear": ()},
    # Last, as it runs on every PR edit and could use up the lookups.
    "pr-title.yml": {"PR title": ("Check for a scoped Conventional Commit title",)},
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


def actions(api, start, end, clock=time.monotonic):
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
                if step in LEGACY_STEPS and not observed:
                    continue
                yield f"| {step} | {counts(observed)} |"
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


def report(now, revision, api=gh_api):
    today = now.astimezone(timezone.utc).date()
    start, end = str(today - timedelta(days=7)), str(today - timedelta(days=1))
    return "\n".join([
        "# Weekly Local Cardboard health", "",
        f"Runs created **{start} through {end} UTC**, inclusive. [Revision {revision[:12]}]({BASE}/commit/{revision}).",
        "",
        "Selected jobs and steps count all observed attempts, including later reruns. "
        "Skipped checks can be intentional. No data means no result was observed. "
        "Warning steps can report success despite findings.",
        "",
        *actions(api, start, end), *snapshot(revision), GAPS,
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
    markdown = report(datetime.now(timezone.utc), revision)
    if target := os.getenv("GITHUB_STEP_SUMMARY"):
        print(f"::notice title=Summary SHA-256::{append_summary(Path(target), markdown)}")
    else:
        print(markdown, end="")

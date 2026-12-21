import hashlib
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import weekly_health as health

NOW = datetime(2026, 12, 14, 6, 41, tzinfo=timezone.utc)
UNTRUSTED = "untrusted | <img src=x>"


def run(number, result="success", attempt=1, created="2026-12-10T12:00:00Z"):
    return dict(id=number, conclusion=result, run_attempt=attempt, created_at=created,
                display_title=UNTRUSTED)


def job(number, result="success", attempt=1, name="CI"):
    return dict(id=number, name=name, conclusion=result, run_attempt=attempt, steps=[
        dict(name="Test", conclusion=result),
        dict(name="Audit dependencies", conclusion="skipped"),
    ])


def fixture(runs, jobs, workflow="ci.yml"):
    def api(path):
        if path.startswith("workflows/"):
            if not path.startswith(f"workflows/{workflow}/"):
                return {"total_count": 0, "workflow_runs": []}
            page = int(path.split("&page=")[1])
            return {"total_count": len(runs), "workflow_runs": runs[(page-1)*100:page*100]}
        batch = jobs[int(path.split("/")[1])]
        return {"total_count": len(batch), "jobs": batch}
    return api


class WeeklyHealth(unittest.TestCase):
    def test_warning_steps_and_alert_failures(self):
        ci = job(1)
        ci["steps"].extend([
            dict(name="Secret scan (warning)", conclusion="failure"),
            dict(name="Dev updater ShellCheck (warning)", conclusion="skipped"),
        ])
        text = health.report(NOW, "a" * 40, fixture([run(1)], {1: [ci]}))
        self.assertIn("| Secret scan (warning) | 0 | 1 | 0 | 0 | 0 | 0 |", text)
        self.assertIn("| Dev updater ShellCheck (warning) | 0 | 0 | 0 | 0 | 1 | 0 |", text)

        alert = job(2, "failure", name="File it in Linear")
        api = fixture([run(2, "failure")], {2: [alert]}, "dev-sync-alert.yml")
        text = health.report(NOW, "a" * 40, api)
        self.assertIn("| **File it in Linear** | 0 | 1 | 0 | 0 | 0 | 0 |", text)
        self.assertIn("latest attempt: [2]", text)

    def test_lint_rules(self):
        def failing(number, step):
            failed = job(number, "failure")
            failed["steps"].append(dict(name=step, conclusion="failure"))
            return failed

        # Titles as Oxlint writes them in Actions, among other annotations.
        titles = {
            1: [dict(title="typescript(no-floating-promises)", message=UNTRUSTED),
                dict(title="typescript-eslint(no-floating-promises)"), dict(title="eslint(no-unused-vars)"),
                dict(title="vitest(valid-expect)"), dict(title=UNTRUSTED), dict(title=None)],
            2: [dict(title="Process completed with exit code 1.")],
        }

        def annotations(number):
            if number not in titles:
                raise OSError(UNTRUSTED)
            return titles[number]

        def git(*args):
            self.assertIn(":!apps/api/test/lint-fixtures.ts", args)
            self.assertEqual(args[:3], ("log", "--since=2026-12-07T00:00:00Z", "--until=2026-12-13T23:59:59Z"))
            return ("+++ b/src/a.ts\n+  // oxlint-disable-next-line no-unused-vars, local/no-bare-pipe -- why\n"
                    f"+  // @ts-expect-error: {UNTRUSTED}\n-  // @ts-ignore\n+#[allow(clippy::too_many_lines)]\n"
                    "+/* oxlint-disable */\n")

        jobs = [failing(1, "Lint"), failing(2, "Web lint"), failing(3, "Search daemon (warning)"),
                failing(4, "Lint candidates (warning)"), failing(5, "Test")]
        text = health.report(NOW, "a" * 40, fixture([run(1, "failure")], {1: jobs}), annotations, git)
        self.assertIn("Job attempts with a failed lint step: 3. Left unread: 1.", text)
        self.assertIn("| Lint candidates (warning) | 0 | 1 | 0 | 0 | 0 | 0 |", text)
        for row in (
            "| `typescript/no-floating-promises` | 1 | 0 |",
            "| `no-unused-vars` | 1 | 1 |",
            "| `vitest/valid-expect` | 1 | 0 |",
            "| `local/no-bare-pipe` | 0 | 1 |",
            "| `@ts-expect-error` | 0 | 1 |",
            "| `clippy::too_many_lines` | 0 | 1 |",
            "| `(every rule)` | 0 | 1 |",
        ):
            self.assertIn(row, text)
        self.assertEqual(text.count("| `"), 7)
        self.assertNotIn(UNTRUSTED, text)

        text = health.report(NOW, "a" * 40, fixture([run(1)], {1: [job(1)]}), git=lambda *args: "")
        self.assertIn("Job attempts with a failed lint step: 0. Left unread: 0.", text)
        self.assertIn("No failed lint step named a rule, and no suppression was added.", text)
        self.assertIn("Missing suppression counts", health.report(NOW, "a" * 40, fixture([], {})))
        # Past the deadline no annotation is read: the summary must still be written in time.
        late = "\n".join(health.lint_rules([1, 2], "2026-12-07", "2026-12-13", self.fail, git, 5, lambda: 5))
        self.assertIn("Job attempts with a failed lint step: 2. Left unread: 2.", late)

    def test_window_and_attempts(self):
        runs = [
            run(1, attempt=2, created="2026-12-07T00:00:00Z"),
            run(2, "failure", created="2026-12-13T23:59:59Z"),
            run(3, "cancelled"),
            run(4, created="2026-12-14T00:00:00Z"),
            run(5, created="2026-12-06T23:59:59Z"),
        ]
        api = fixture(runs, {
            1: [job(10, "failure"), job(11, attempt=2)],
            2: [job(20, "failure"), job(21, name=UNTRUSTED)],
            3: [job(30, "cancelled")],
        })
        text = health.report(NOW, "a" * 40, api)
        self.assertIn("2026-12-07 through 2026-12-13 UTC", text)
        self.assertIn("No runs in this window.", text)
        self.assertIn("Runs observed: 3.", text)
        self.assertIn("Runs with reruns: 1. [1]", text)
        self.assertIn("latest attempt: [2]", text)
        self.assertIn("[2](https://github.com/Local-Cardboard/localcardboard/actions/runs/2)", text)
        self.assertNotIn("/runs/3)", text)
        self.assertIn("| Runs (latest) | 1 | 1 | 0 | 1 | 0 | 0 |", text)
        self.assertIn("| Test | 1 | 2 | 0 | 1 | 0 | 0 |", text)
        self.assertIn("| Audit dependencies | 0 | 0 | 0 | 0 | 4 | 0 |", text)
        self.assertIn("| Lint | no data", text)
        self.assertNotIn(UNTRUSTED, text)

    def test_web_steps_are_separate_from_backend_checks(self):
        legacy = job(2)
        legacy["steps"] = []
        web = job(1, "failure")
        web["steps"] = [dict(name="Test", conclusion="skipped")]
        for step in ("lint", "typecheck", "test", "build"):
            web["steps"].append(dict(name=f"Web {step}", conclusion="failure"))
            legacy["steps"].append(dict(name=f"Web {step} (warning)", conclusion="success"))
        text = health.report(NOW, "a" * 40, fixture([run(1, "failure"), run(2)], {1: [web], 2: [legacy]}))
        self.assertIn("| Test | 0 | 0 | 0 | 0 | 1 | 0 |", text)
        for step in ("lint", "typecheck", "test", "build"):
            self.assertIn(f"| Web {step} | 0 | 1 | 0 | 0 | 0 | 0 |", text)
            self.assertIn(f"| Web {step} (warning) | 1 | 0 | 0 | 0 | 0 | 0 |", text)

    def test_pagination_and_budget(self):
        api = fixture([run(i) for i in range(101)], {0: [job(1)]})
        ticks = iter([0, 0])
        text = "\n".join(health.actions(api, "2026-12-07", "2026-12-13", lambda: next(ticks, 500)))
        self.assertIn("Runs observed: 101.", text)
        self.assertIn("100 left unread", text)
        self.assertIn("| Test | 1 |", text)

    def test_unavailable_and_incomplete_responses(self):
        def api(path):
            if "nightly.yml" in path:
                raise OSError(UNTRUSTED)
            if "ci.yml" in path:
                return {"total_count": 4, "workflow_runs": [run(1), run(2), run(3)]}
            if "runs/1/" in path:
                return {"total_count": 101, "jobs": [job(1)]}
            if "runs/2/" in path:
                return {"total_count": 0, "jobs": []}
            return {"jobs": [job(3)]}

        text = health.report(NOW, "a" * 40, api)
        self.assertIn("Missing run data", text)
        self.assertIn("Partial run list", text)
        self.assertIn("3 missing or incomplete", text)
        self.assertIn("| Test | no data", text)
        self.assertNotIn(UNTRUSTED, text)

    def test_summary_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "summary.md"
            text = health.report(NOW, "a" * 40, fixture([], {}))
            receipt = health.append_summary(target, text)
            self.assertEqual(target.read_text(), text)
            self.assertEqual(receipt, hashlib.sha256(text.encode()).hexdigest())

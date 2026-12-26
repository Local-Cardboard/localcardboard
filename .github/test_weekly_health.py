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


def job(number, result="success", attempt=1, name="Checks"):
    return dict(id=number, name=name, conclusion=result, run_attempt=attempt, steps=[
        dict(name="Lint", conclusion=result),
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
        self.assertIn("| Lint | 1 | 2 | 0 | 1 | 0 | 0 |", text)
        self.assertIn("| Audit dependencies | 0 | 0 | 0 | 0 | 4 | 0 |", text)
        self.assertIn("| Typecheck | no data", text)
        self.assertNotIn(UNTRUSTED, text)

    def test_web_steps_are_separate_from_backend_checks(self):
        legacy = job(2)
        legacy["steps"] = []
        web = job(1, "failure")
        web["steps"] = [dict(name="Lint", conclusion="skipped")]
        for step in ("lint", "typecheck", "test", "build"):
            web["steps"].append(dict(name=f"Web {step}", conclusion="failure"))
            legacy["steps"].append(dict(name=f"Web {step} (warning)", conclusion="success"))
        text = health.report(NOW, "a" * 40, fixture([run(1, "failure"), run(2)], {1: [web], 2: [legacy]}))
        self.assertIn("| Lint | 0 | 0 | 0 | 0 | 1 | 0 |", text)
        for step in ("lint", "typecheck", "test", "build"):
            self.assertIn(f"| Web {step} | 0 | 1 | 0 | 0 | 0 | 0 |", text)
            self.assertIn(f"| Web {step} (warning) | 1 | 0 | 0 | 0 | 0 | 0 |", text)

    def test_search_daemon_step_before_and_after_it_blocked(self):
        old, new = job(1, name="Search daemon"), job(2, "failure", name="Search daemon")
        old["steps"] = [dict(name="Search daemon (warning)", conclusion="success")]
        new["steps"] = [dict(name="Search daemon", conclusion="failure")]
        text = health.report(NOW, "a" * 40, fixture([run(1), run(2, "failure")], {1: [old], 2: [new]}))
        self.assertIn("| **Search daemon** | 1 | 1 | 0 | 0 | 0 | 0 |", text)
        self.assertIn("| Search daemon | 0 | 1 | 0 | 0 | 0 | 0 |", text)
        self.assertIn("| Search daemon (warning) | 1 | 0 | 0 | 0 | 0 | 0 |", text)
        text = health.report(NOW, "a" * 40, fixture([run(2, "failure")], {2: [new]}))
        self.assertNotIn("Search daemon (warning)", text)

    def test_pagination_and_budget(self):
        api = fixture([run(i) for i in range(101)], {0: [job(1)]})
        ticks = iter([0, 0])
        text = "\n".join(health.actions(api, "2026-12-07", "2026-12-13", lambda: next(ticks, 500)))
        self.assertIn("Runs observed: 101.", text)
        self.assertIn("100 left unread", text)
        self.assertIn("| Lint | 1 |", text)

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
        self.assertIn("| Typecheck | no data", text)
        self.assertNotIn(UNTRUSTED, text)

    def test_summary_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "summary.md"
            text = health.report(NOW, "a" * 40, fixture([], {}))
            receipt = health.append_summary(target, text)
            self.assertEqual(target.read_text(), text)
            self.assertEqual(receipt, hashlib.sha256(text.encode()).hexdigest())

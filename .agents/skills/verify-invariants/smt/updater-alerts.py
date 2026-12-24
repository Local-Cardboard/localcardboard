"""Claims about the times in the live units and the stock alerts, proved with Z3.

before:  a check that a timer started before 6 am still reads its clock before 6 am, so it judges
         the day before, if it gets there within 59 s.
saved:   a delivery due at 6 am is saved before any check judges the new day, if its import
         starts, waits and saves within a minute.
publish: no check calls a healthy publication unconfirmed, if no build holds the publication
         lock for PUBLICATION_GRACE_MS less the import's own publication.
quiet:   the nightly publisher has made its last try before 6 am, if it could start by 4:42.
reach:   an alert reaches a receiver that works within a minute and its own answer, plus a
         minute for each older notice, if no try failed.
apart:   the receiver accepts an alert at least 20 s before the sender posts its recovery, if
         the clock isn't set back between the two runs.

Every number comes from deploy/live or the tools' own source, so a change there is checked again.
apps/api/test/proofs/updater-alerts-sender.test.ts runs the real sender on each second of its waits.

Run with: $Z3PY .agents/skills/verify-invariants/smt/updater-alerts.py
Exits 1 if a claim fails or holds without its premise.
"""

import re
import sys
from pathlib import Path

from z3 import And, If, Int, Not, Real, Solver, sat, unsat

ROOT = Path(__file__).resolve().parents[4]
failed = False


def read(path, pattern):
    """The numbers that this pattern finds, which must be there exactly once."""
    found = re.findall(pattern, (ROOT / path).read_text(), re.M)
    if len(found) != 1:
        sys.exit(f"{path}: {pattern!r} matches {len(found)} times")
    numbers = found[0] if isinstance(found[0], tuple) else (found[0],)
    return [int(number.replace("_", "")) for number in numbers]


def report(claim, premises, conclusion, holds=True):
    global failed
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*premises, Not(conclusion))
    result = solver.check()
    if result == (unsat if holds else sat):
        print(f"proved {claim}" if holds else f"caught {claim}")
        return
    failed = True
    print(f"FAILED {claim}: {result}")
    if result == sat:
        print(f"  {solver.model()}")


# Seconds since midnight in America/Chicago.
HOUR = 3600
[turns] = read("apps/api/src/tools/check-stock.ts", r"interval '(\d+) hours'")
SIX = turns * HOUR
CHECK_TIMER = "deploy/live/lcb-stock-check@.timer"
[first, every] = read(CHECK_TIMER, r"^OnCalendar=\*-\*-\* \*:(\d+)/(\d+):00 America/Chicago$")
[offset_minutes] = read(CHECK_TIMER, r"^RandomizedOffsetSec=(\d+)min$")
[check_accuracy] = read(CHECK_TIMER, r"^AccuracySec=(\d+)s$")

tick, offset, late, delay = Int("tick"), Real("offset"), Real("late"), Real("delay")
nominal = (first + every * tick) * 60
starts = [0 <= offset, offset <= offset_minutes * 60, 0 <= late, late <= check_accuracy]
check = nominal + offset + late
report(
    "before: a check that a timer starts before 6 am judges the day before",
    [*starts, nominal < SIX, 0 <= delay, delay < 59],
    check + delay < SIX,
)
report(
    "before: a check that takes a minute to read its clock",
    [*starts, nominal < SIX, 0 <= delay, delay < 60],
    check + delay < SIX,
    holds=False,
)

accuracy, save = Real("accuracy"), Real("save")
importing = [0 <= accuracy, 0 <= save]
judges = [*starts, nominal >= SIX, 0 <= delay]
report(
    "saved: a check of the new day comes after a delivery saved within a minute",
    [*judges, *importing, accuracy + save < 60],
    SIX + accuracy + save < check + delay,
)
report(
    "saved: an import timer with systemd's default accuracy of a minute",
    [*judges, *importing, accuracy <= 60, save < 10],
    SIX + accuracy + save < check + delay,
    holds=False,
)

[minutes, unit] = read(
    "apps/api/src/tools/check-stock.ts", r"^const PUBLICATION_GRACE_MS = (\d+) \* (60_000);$"
)
grace = minutes * unit / 1000
PUBLISH = "deploy/live/lcb-search-publish.service"
[tries] = read(PUBLISH, r"^StartLimitBurst=(\d+)$")
[limit] = read(PUBLISH, r"^TimeoutStartSec=(\d+)min$")
[rest] = read(PUBLISH, r"^RestartSec=(\d+)min$")

# A build takes the lock at 0 and holds it for `build`. A delivery is saved at `saved` meanwhile,
# waits for the lock, then publishes. The check reads its clock at `now` while the import runs.
build, saved, own, now = Real("build"), Real("saved"), Real("own"), Real("now")
waiting = [0 <= saved, saved <= build, 0 <= own, saved <= now, now < build + own]
report(
    "publish: a delivery that waits for a build of under five minutes is never unconfirmed",
    [*waiting, build + own <= grace],
    now - saved < grace,
)
report(
    "publish: a build that takes all the time its unit allows",
    [*waiting, build <= limit * 60, own < 30],
    now - saved < grace,
    holds=False,
)

# systemd waits up to 90 s for a stopped try to end, unless a unit says otherwise, and starts a
# timer up to a minute late.
STOP = 90
begin = Real("begin")
runs = [Real(f"try{n}") for n in range(tries)]
stops = [Real(f"stop{n}") for n in range(tries)]
timed = [
    *[And(0 <= run, run <= limit * 60) for run in runs],
    *[And(0 <= stop, stop <= STOP) for stop in stops],
]
last = begin + sum(runs) + sum(stops) + (tries - 1) * rest * 60
[hour, minute] = read(
    "deploy/live/lcb-search-publish.timer",
    r"^OnCalendar=\*-\*-\* 0(\d):(\d\d):00 America/Chicago$",
)
scheduled = (hour * 60 + minute) * 60
report(
    "quiet: a publisher that starts within a minute of its time is done before 6 am",
    [*timed, scheduled <= begin, begin <= scheduled + 60],
    last < SIX,
)
# The unit waits for an import that is still running, however long that takes.
report(
    "quiet: a publisher that an import holds up until 4:42 is done before 6 am",
    [*timed, scheduled <= begin, begin <= (4 * 60 + 42) * 60],
    last < SIX,
)
report(
    "quiet: a publisher that an import holds up until 4:43",
    [*timed, scheduled <= begin, begin <= (4 * 60 + 43) * 60],
    last < SIX,
    holds=False,
)

SEND = "apps/api/src/tools/send-stock-alerts.ts"
[answer_ms] = read(SEND, r"^const ANSWER_LIMIT_MS = (\d+_\d+);$")
[most, base, less] = read(
    SEND,
    r"^  return Math\.min\((\d), (\d) \*\* Math\.max\(0, failures - 1\)\) \* 60_000 - (\d+_\d+);$",
)
answer = answer_ms / 1000


def wait_after(failures):
    return min(most, base ** max(0, failures - 1)) * 60 - less / 1000


# What the real sender does (updater-alerts-sender.test.ts).
if [wait_after(n) for n in range(7)] != [30, 30, 90, 210, 270, 270, 270]:
    sys.exit("waitAfter is not what the sender's test found")

[second] = read("deploy/live/lcb-stock-alerts.timer", r"^OnCalendar=\*-\*-\* \*:\*:(\d+)$")
[send_accuracy] = read("deploy/live/lcb-stock-alerts.timer", r"^AccuracySec=(\d+)s$")
recorded, run, older = Real("recorded"), Int("run"), Int("older")
jitter, jitter_before, reply = Real("jitter"), Real("jitter_before"), Real("reply")
minute_of = lambda n, wobble: n * 60 + second + wobble
# `run` is the first run after the alert is recorded. Each older notice takes one run.
first_run = [minute_of(run - 1, 0) < recorded, recorded <= minute_of(run, 0), older >= 0]
wobbles = [And(0 <= one, one <= send_accuracy) for one in (jitter, jitter_before)]
accepted = minute_of(run + older, jitter) + reply
report(
    "reach: an alert waits a minute for each older notice, and at most one more",
    [*first_run, *wobbles, 0 <= reply, reply <= answer],
    accepted < recorded + 61 + answer + 60 * older,
)
report(
    "reach: no two runs of the timer are closer than the wait after an accepted notice",
    wobbles,
    minute_of(run + 1, jitter) - minute_of(run, jitter_before) >= wait_after(0),
)
report(
    "reach: an alert behind older notices",
    [*first_run, *wobbles, 0 <= reply, reply <= answer],
    accepted < recorded + 61 + answer,
    holds=False,
)

# The sender dates a try by its run's start, and the receiver accepts it up to `answer` later.
began, took, shift, next_run = Real("began"), Real("took"), Real("shift"), Real("next_run")
since = next_run + shift - began
posts = If(since < 0, True, since >= wait_after(0))
order = [0 <= took, took <= answer, next_run >= began + took, posts]
report(
    "apart: a recovery follows its alert's acceptance by at least 20 s",
    [*order, shift == 0],
    next_run - (began + took) >= 20,
)
report(
    "apart: a clock that jumps ahead shortens that by no more than its jump",
    [*order, shift >= 0],
    next_run - (began + took) >= wait_after(0) - answer - shift,
)
report(
    "apart: a clock set back between the two runs",
    [*order, shift <= 0],
    next_run - (began + took) >= 20,
    holds=False,
)

sys.exit(failed)

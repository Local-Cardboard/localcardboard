#!/usr/bin/env python3
"""Waits for one or more background PIDs using Linux pidfd_open + poll (zero polling).

Exit codes: 0 when done, 124 on --timeout, 2 on bad arguments, 1 on error.
"""

from collections import deque
import errno
import math
import os
import select
import signal
import sys
import time

MAX_POLL_MS = 86_400_000  # 1-day slice; avoids poll()'s int32 ms overflow on huge timeouts.
USAGE = "usage: tools/wait-pid.py [--timeout <seconds>] [--any] [--log <path>] [--tail <lines>] <pid> [pid...]"


def die(message: str, code: int = 2) -> None:
    print(f"wait-pid: {message}", file=sys.stderr)
    sys.exit(code)


def parse_args(argv: list[str]):
    timeout_raw, any_mode, tail_raw, logs, raw_pids = None, False, "20", [], []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg in ("-h", "--help"):
            print(USAGE)
            sys.exit(0)
        elif arg == "--any":
            any_mode = True
        elif arg in ("--timeout", "--log", "--tail"):
            if i + 1 >= len(argv):
                die(f"{arg} requires a value")
            i += 1
            if arg == "--timeout":
                timeout_raw = argv[i]
            elif arg == "--log":
                logs.append(argv[i])
            else:
                tail_raw = argv[i]
        elif arg.startswith(("--timeout=", "--log=", "--tail=")):
            key, val = arg.split("=", 1)
            if key == "--timeout":
                timeout_raw = val
            elif key == "--log":
                logs.append(val)
            else:
                tail_raw = val
        elif arg == "--":
            raw_pids.extend(argv[i + 1 :])
            break
        elif arg.startswith("-"):
            die(f"unknown option: {arg}")
        else:
            raw_pids.append(arg)
        i += 1

    if not raw_pids:
        die("at least one PID is required")
    pids: list[int] = []
    for raw in raw_pids:
        if not raw.isdigit() or int(raw) < 1:
            die(f"invalid PID: {raw}")
        if int(raw) not in pids:
            pids.append(int(raw))

    timeout: float | None = None
    if timeout_raw is not None:
        try:
            timeout = float(timeout_raw)
        except ValueError:
            die(f"invalid --timeout: {timeout_raw}")
        if not math.isfinite(timeout) or timeout <= 0:
            die(f"--timeout must be a positive finite number, not {timeout_raw}")

    if not tail_raw.isdigit():
        die(f"--tail must be a non-negative whole number, not {tail_raw}")
    return pids, any_mode, timeout, logs, int(tail_raw)


def print_logs(logs: list[str], tail_lines: int) -> None:
    if tail_lines <= 0:
        return
    for path in logs:
        if not os.path.isfile(path):
            print(f"==> {path} (missing) <==")
            continue
        print(f"==> {path} (last {tail_lines} lines) <==")
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in deque(handle, maxlen=tail_lines):
                sys.stdout.write(line if line.endswith("\n") else f"{line}\n")


def main() -> int:
    pids, any_mode, timeout, logs, tail_lines = parse_args(sys.argv[1:])
    if not hasattr(os, "pidfd_open") or not hasattr(select, "poll"):
        die("needs Linux and python3 with os.pidfd_open", 1)

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda signum, _frame: sys.exit(128 + signum))

    started = time.monotonic()
    deadline = (started + timeout) if timeout is not None else None
    poller = select.poll()
    fd_to_pid: dict[int, int] = {}
    already_exited: list[int] = []

    for pid in pids:
        try:
            fd = os.pidfd_open(pid, 0)
        except ProcessLookupError:
            already_exited.append(pid)
        except PermissionError:
            die(f"cannot inspect pid {pid} (permission denied)", 1)
        except OSError as exc:
            msg = "needs Linux and python3 with os.pidfd_open" if exc.errno == errno.ENOSYS else f"pid {pid}: {exc.strerror or exc}"
            die(msg, 1)
        else:
            fd_to_pid[fd] = pid
            poller.register(fd, select.POLLIN)

    for pid in already_exited:
        print(f"wait-pid: pid {pid} already-exited (0.00s)", flush=True)

    status = 0
    while fd_to_pid and not (any_mode and already_exited):
        if deadline is not None:
            remaining_ms = (deadline - time.monotonic()) * 1000.0
            if remaining_ms <= 0:
                still = ", ".join(str(p) for p in fd_to_pid.values())
                print(f"wait-pid: timed out after {time.monotonic() - started:.2f}s; still running: {still}", file=sys.stderr)
                status = 124
                break
            events = poller.poll(min(remaining_ms, MAX_POLL_MS))
        else:
            events = poller.poll()
        if not events:
            continue
        now = time.monotonic() - started
        for fd, _mask in events:
            pid = fd_to_pid.pop(fd, None)
            if pid is None:
                continue
            poller.unregister(fd)
            os.close(fd)
            print(f"wait-pid: pid {pid} exited ({now:.2f}s)", flush=True)
        if any_mode:
            break

    print_logs(logs, tail_lines)
    return status


if __name__ == "__main__":
    sys.exit(main())

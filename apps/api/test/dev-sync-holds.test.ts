import { it } from "vitest";
import { onLinux } from "./linux-only";
import { updaterScript } from "./updater-script";

const linux = onLinux("dev-sync-holds.test.ts", "the dev machine's updater");

it.runIf(linux).concurrent(
  "uses up each recorded check once and rolls back an unhealthy release",
  updaterScript("sync", "records"),
  60_000,
);

it.runIf(linux).concurrent(
  "holds a failed release until its inputs change, then refreshes search and queues upgrades",
  updaterScript("sync", "holds"),
  60_000,
);

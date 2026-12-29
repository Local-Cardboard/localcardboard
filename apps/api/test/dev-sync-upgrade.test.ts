import { it } from "vitest";
import { onLinux } from "./linux-only";
import { updaterScript } from "./updater-script";

const linux = onLinux("dev-sync-upgrade.test.ts", "the dev machine's updater");

it.runIf(linux).concurrent(
  "checks the upgrade source before pausing and preserves a pause through retries",
  updaterScript("upgrade", "updates"),
  30_000,
);

it.runIf(linux).concurrent(
  "keeps the installed updater when a replacement is invalid",
  updaterScript("upgrade", "sources"),
  30_000,
);

it.runIf(linux).concurrent(
  "keeps the installed updater when a replacement cannot install or start",
  updaterScript("upgrade", "startups"),
  30_000,
);

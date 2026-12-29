import { it } from "vitest";
import { onLinux } from "./linux-only";
import { updaterScript } from "./updater-script";

const linux = onLinux("dev-sync-sync.test.ts", "the dev machine's updater");

it.runIf(linux).concurrent(
  "keeps the last good release through failed and interrupted updates",
  updaterScript("sync", "recovery"),
  60_000,
);

it.runIf(linux).concurrent(
  "skips web and documentation changes and deploys every other change",
  updaterScript("sync", "skips"),
  60_000,
);

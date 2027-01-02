import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { temporaryFolder } from "../temporary-folder";
import { bash, repoFile, write } from "./tools-deploy-b-scripts";

const linux = onLinux("properties/tools-deploy-b-installs.test.ts", "service installation");

function setup() {
  const home = temporaryFolder("lcb-install-");
  const cwd = join(home, "checkout");
  const conf = join(home, ".config/systemd/user");
  const dev = join(home, ".local/share/localcardboard/dev");
  const original = join(home, "localcardboard/apps/api");
  mkdirSync(conf, { recursive: true });
  mkdirSync(join(cwd, "apps/api"), { recursive: true });
  const put = (file: string, content: string) => write(join(cwd, "deploy/dev", file), content);
  for (const file of [
    "install-updater.sh",
    "install-search.sh",
    "lcb-dev-sync.service",
    "lcb-dev-sync.timer",
    "lcb-dev-upgrade.service",
    "lcb-dev-upgrade.path",
    "checkout.conf",
    "lcb-searchd.service",
    "search.conf",
    "tell.sh",
    "check.sh",
    "check.mjs",
    "guard.sh",
  ])
    put(file, repoFile("deploy/dev/" + file));
  put(
    "sync.sh",
    `#!/bin/sh
echo "$*" >> "$HOME/calls"
[ "$1" != --check-main ] || exit "$CHECK_MAIN"
`,
  );
  const stub = (file: string, code: string) => write(join(home, "bin", file), "#!/bin/sh\n" + code);
  stub(
    "git",
    `case $* in
 'status --porcelain') exit 0;;
 'rev-parse HEAD') echo ${"2".repeat(40)};;
 *) exit 9;;
esac`,
  );
  stub(
    "systemctl",
    `echo "$*" >>"$HOME/calls"
if [ "$*" = "--user start lcb-dev-sync.service" ]; then
  flock -n "$HOME/.local/share/localcardboard/dev/sync.lock" true
fi`,
  );
  stub("systemd-analyze", 'echo "$*" >>"$HOME/calls"');
  stub(
    "curl",
    `for last; do :; done
case "$last" in
  http://127.0.0.1:3000/api/health) printf '%s\\n' "$HEALTH" ;;
  http://127.0.0.1:3011/health) printf '%s\\n' "$ASSETS_HEALTH" ;;
  *) exit 7 ;;
esac`,
  );
  write(join(home, "calls"), "");
  const run = (name: "updater" | "search", values: Record<string, string> = {}) =>
    bash(`bash deploy/dev/install-${name}.sh`, {
      cwd,
      env: {
        PATH: join(home, "bin") + ":" + process.env.PATH,
        HOME: home,
        CHECK_MAIN: "0",
        LCB_DEV_ORIGIN: "https://dev.invalid:3010",
        ASSETS_HEALTH: '{"ok":true}',
        ...values,
      },
    });
  return { dev, original, conf, run, calls: () => readFileSync(join(home, "calls"), "utf8") };
}

describe.runIf(linux)("dev first install", () => {
  it("checks the proposed checkout before installing, preserving the separate running checkout on retry", async () => {
    const { original, dev, conf, run, calls } = setup();
    expect((await run("updater")).out).toContain("separate checkout");
    mkdirSync(original, { recursive: true });
    expect((await run("updater", { CHECK_MAIN: "75" })).status).toBe(75);
    expect(existsSync(dev)).toBe(false);
    for (let i = 0; i < 2; i++) {
      const result = await run("updater");
      expect(result.status, result.out).toBe(0);
      expect(readlinkSync(join(dev, "current"))).toBe(original);
    }
    expect(readFileSync(join(conf, "lcb-dev-sync.env"), "utf8")).toBe(
      "LCB_DEV_ORIGIN=https://dev.invalid:3010\n",
    );
    expect(calls()).toContain("--check\n--user daemon-reload");
    expect(calls().match(/enable --now lcb-dev-sync.timer/g)).toHaveLength(2);
  });

  it("won't replace an active release", async () => {
    const { dev, original, run, calls } = setup();
    mkdirSync(original, { recursive: true });
    mkdirSync(dev, { recursive: true });
    const current = join(dev, "current");
    symlinkSync("managed", current);
    expect((await run("updater")).out).toContain("Check existing");
    expect(readlinkSync(current)).toBe("managed");
    expect(calls()).not.toContain("daemon-reload");
  });

  it("checks the environment before any restart and confirms daemon health after releasing the lock", async () => {
    const { dev, conf, run, calls } = setup();
    mkdirSync(dev, { recursive: true });
    const file = join(conf, "lcb-player-api.env");
    expect((await run("search")).out).toContain("Missing");
    write(file, " LCB_SEARCH_SOCKET=/stale\n");
    expect((await run("search")).out).toContain("override");
    expect(calls()).toBe("");
    write(file, "");
    const health = (target: string) => JSON.stringify({ ok: true, searches: target });
    expect((await run("search", { HEALTH: health("postgres") })).status).not.toBe(0);
    expect(
      (await run("search", { HEALTH: health("daemon"), ASSETS_HEALTH: '{"ok":false}' })).status,
    ).not.toBe(0);
    const ok = await run("search", { HEALTH: health("daemon") });
    expect(ok.status, ok.out).toBe(0);
    expect(JSON.parse(ok.out)).toEqual({ ok: true, searches: "daemon" });
    const searchConf = repoFile("deploy/dev/search.conf");
    for (const unit of ["lcb-player-api", "lcb-dev-assets"]) {
      expect(readFileSync(join(conf, `${unit}.service.d/search.conf`), "utf8")).toBe(searchConf);
    }
    expect(calls()).toContain(
      "--user restart lcb-player-api.service lcb-dev-assets.service\n--user start lcb-dev-sync.service",
    );
  });
});

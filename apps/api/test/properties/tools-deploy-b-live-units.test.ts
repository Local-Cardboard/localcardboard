// The live server's systemd units, read together with the code that takes their settings.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  getDatabaseIdleConnections,
  getDatabasePoolMax,
  getPhotonUrl,
  getSearchDaemon,
} from "@/lib/env";
import { onLinux } from "../linux-only";
import { temporaryFolder } from "../temporary-folder";
import { runs } from "./runs";
import { bash, cut, REPO, repoFile, write } from "./tools-deploy-b-scripts";

const linux = onLinux("properties/tools-deploy-b-live-units.test.ts", "live service install");

/** A unit's settings as systemd reads them: a repeated list grows, and an empty value clears it. */
function readUnit(text: string) {
  const settings = new Map<string, string[]>();
  for (const line of text.replaceAll(/\\\n\s*/g, " ").split("\n")) {
    const [, key, value] = /^([A-Za-z]+)=(.*)$/.exec(line.trim()) ?? [];
    if (key === undefined) continue;
    settings.set(key, value === "" ? [] : [...(settings.get(key) ?? []), value!]);
  }
  const words = (value: string) =>
    [...value.matchAll(/(?:"[^"]*"|'[^']*'|\S)+/g)].map(([word]) => word.replaceAll(/["']/g, ""));
  const env: Record<string, string> = {};
  for (const assignment of (settings.get("Environment") ?? []).flatMap(words)) {
    env[assignment.slice(0, assignment.indexOf("="))] = assignment.slice(
      assignment.indexOf("=") + 1,
    );
  }
  const last = (key: string) => settings.get(key)?.at(-1);
  const command = words(last("ExecStart") ?? "");
  const resolved = command.map((word) =>
    word.replaceAll(/\$\{(\w+)\}/g, (whole, name: string) => env[name] ?? whole),
  );
  const option = (name: string) => {
    const at = resolved.indexOf(name);
    return at < 0 ? undefined : resolved[at + 1];
  };
  return { env, last, command, option };
}

const folder = join(REPO, "deploy/live");
const units = new Map(
  readdirSync(folder)
    .filter((name) => /\.(service|timer)$/.test(name))
    .map((name) => [name, readUnit(readFileSync(join(folder, name), "utf8"))]),
);
const unit = (name: string) => units.get(name)!;
const site = unit("lcb-player-api.service");
const publisher = unit("lcb-search-publish.service");
const timer = unit("lcb-search-publish.timer");

const SECONDS: { [name: string]: number } = { "": 1, s: 1, sec: 1, min: 60, h: 3_600 };
function seconds(span: string | undefined): number | undefined {
  if (span === undefined) return undefined;
  const parts = [...span.matchAll(/(\d+)\s*([a-z]*)/g)];
  return parts.reduce((total, [, count, name]) => total + Number(count) * SECONDS[name!]!, 0);
}

// Every setting named in the API's source, with the files that read it.
const readers = new Map<string, string[]>();
const source = join(REPO, "apps/api/src");
for (const file of readdirSync(source, { recursive: true, encoding: "utf8" })) {
  if (!/\.(ts|tsx|mjs)$/.test(file)) continue;
  const text = readFileSync(join(source, file), "utf8");
  const names = [...text.matchAll(/\benv\.([A-Z][A-Z\d_]+)/g)].map(([, name]) => name!);
  for (const [, list] of text.matchAll(/\{([^{}]*)\} = process\.env/g)) {
    names.push(...[...list!.matchAll(/\b([A-Z][A-Z\d_]+)\b/g)].map(([, name]) => name!));
  }
  for (const name of names) readers.set(name, [...(readers.get(name) ?? []), file]);
}
const readBySite = [...readers].filter(([name, files]) =>
  files.some((file) => !/^(tools|imports)\/|publish-search/.test(file) && name !== "NODE_ENV"),
);

describe("the live services", () => {
  // The site's unit once lacked the place lookup (#1167), and nothing said that it must keep its
  // Postgres connections, so the first click after a quiet spell would have waited (#1167).
  it("set every setting the site reads, apart from those left out for a reason", () => {
    const LEFT_OUT = {
      DATABASE_URL: "a secret, in /etc/lcb/database.env",
      MOXFIELD_USER_AGENT: "a secret, in /etc/lcb/moxfield.env",
      LCB_DECK_CLIENT_SOURCE: "needs its own check first",
      LCB_SEARCH_CLIENT_SOURCE: "needs its own check first",
      LCB_SEARCH_STANDBY_SOCKET: "the live server has one daemon",
      DATABASE_POOL_MAX: "the default suits one server",
      NEXT_RUNTIME: "Next.js sets it itself",
    };
    const names = readBySite.map(([name]) => name).toSorted();
    expect(names).toEqual(expect.arrayContaining(["LCB_DB_IDLE_CONNECTIONS", "LCB_PHOTON_URL"]));
    const unset = names.filter((name) => !(name in site.env));
    expect(unset).toEqual(names.filter((name) => name in LEFT_OUT));
    expect(getDatabaseIdleConnections(site.env)).toBe("keep");
    expect(getDatabasePoolMax(site.env)).toBe(4);
    expect(getSearchDaemon(site.env)).toMatchObject({ fallback: "postgres" });
    expect(getPhotonUrl(site.env)).toBeDefined();
  });

  it("set nothing that neither the code nor the service's own command reads", () => {
    for (const [name, { env, command }] of units) {
      for (const setting of Object.keys(env)) {
        const read =
          setting === "NODE_ENV" ||
          readers.has(setting) ||
          command.some((word) => word.includes(`\${${setting}}`));
        expect(read, `${name}: ${setting}`).toBe(true);
      }
    }
  });

  it("listen, on this machine only, at every address another service is given", () => {
    const listening = new Set<string>();
    for (const { option } of units.values()) {
      const host = option("-H") ?? option("-listen-ip");
      const port = option("-p") ?? option("-listen-port");
      if (port !== undefined) {
        expect(host).toBe("127.0.0.1");
        listening.add(`http://${host}:${port}`);
      }
    }
    listening.add(unit("lcb-searchd.service").option("--socket")!);
    let given = 0;
    for (const [name, { env }] of units) {
      for (const [setting, value] of Object.entries(env)) {
        if (!/^https?:|^\/run\//.test(value)) continue;
        expect([...listening], `${name}: ${setting}`).toContain(value);
        given++;
      }
    }
    expect(given).toBeGreaterThanOrEqual(4);
  });

  // Every oneshot CLI unit (pre-bundled Node or tsx) and systemd-run job keeps its own /tmp so
  // shared /tmp cannot tamper with caches or temporary files.
  it("run oneshot CLI units and live script jobs with a /tmp of their own", () => {
    const runners = [...units].filter(
      ([, { command }]) =>
        command.includes("tsx") || command.some((word) => /^dist\/\S+\.mjs$/.test(word)),
    );
    expect(runners.length).toBeGreaterThanOrEqual(7);
    for (const [name, { last }] of runners) expect(last("PrivateTmp"), name).toBe("yes");

    const scripts = readdirSync(folder)
      .filter((name) => name.endsWith(".sh"))
      .map((name) => readFileSync(join(folder, name), "utf8"))
      .join("\n")
      .replaceAll(/\\\n\s*/g, " ");
    const commands = scripts
      .split("\n")
      .filter((line) =>
        /^\s*(?:\w+=\$\()?systemd-run .*User=lcb\b.*(?: tsx | dist\/\S+\.mjs|\$\{places_cmd)/.test(
          line,
        ),
      );
    expect(commands.length).toBeGreaterThanOrEqual(3);
    for (const command of commands) expect(command).toContain(" -p PrivateTmp=yes ");
  });

  // The recovery rehearsal accepts the site only if its health is fully ok, and it has no Photon.
  it("keep their settings in a rehearsal, apart from the ones its copy changes", () => {
    const recover = repoFile("deploy/check/recover.sh");
    const added = cut(recover, '"$live_unit" lcb-player-api "$site" <<UNIT\n', "\nUNIT");
    const copy = readUnit(
      `${readFileSync(join(folder, "lcb-player-api.service"), "utf8")}\n${added
        .replaceAll("$url", "postgresql:///copy")
        .replaceAll("$socket", "/srv/copy.sock")}`,
    );
    expect(getPhotonUrl(copy.env)).toBeUndefined();
    expect(getSearchDaemon(copy.env)).toEqual({ socket: "/srv/copy.sock", fallback: "off" });
    expect(getDatabaseIdleConnections(copy.env)).toBe("keep");
    expect(copy.command).toEqual(site.command);
  });

  // The site closed idle connections after 5 seconds while the tunnel reuses them for up to 90,
  // and the tunnel does not resend a deck check that is lost (#1167).
  it("answer on a connection however long the tunnel left it idle", () => {
    const TUNNEL_SECONDS = 90;
    // Node's own limit, when the command names none.
    const kept = Number(site.option("--keepAliveTimeout") ?? 5_000) / 1_000;
    // The site must never be the first to close, even if its clock starts a little early.
    expect(kept).toBeGreaterThan(TUNNEL_SECONDS + 5);
    // A kept connection holds a stopping site open, so a restart needs a limit of its own.
    const stop = seconds(site.last("TimeoutStopSec")) ?? 90;
    expect(stop).toBeGreaterThanOrEqual(10);
    expect(stop).toBeLessThanOrEqual(30);
  }, 300_000);
});

describe("the nightly search publisher", () => {
  const HOUR = 3_600;
  const START = 4.5 * HOUR;
  const DELIVERIES = 6 * HOUR;
  type Outcome = { ends: "published" | "failed" | "never"; after: number };

  // systemd's own rules, on seconds after midnight in Chicago. Neither change of the clocks falls
  // between 4:30 and 6 am.
  function night(boot: number | undefined, delay: number, outcomes: Outcome[]) {
    const [, hour, minute, second] =
      /^\*-\*-\* (\d+):(\d+):(\d+) America\/Chicago$/.exec(timer.last("OnCalendar") ?? "") ?? [];
    const due =
      hour === undefined ? undefined : Number(hour) * HOUR + Number(minute) * 60 + Number(second);
    const missed = due !== undefined && boot !== undefined && boot > due;
    const catchesUp = /^(yes|true|on|1)$/.test(timer.last("Persistent") ?? "no");
    let at = due === undefined || (missed && !catchesUp) ? undefined : missed ? boot : due + delay;
    const tries: { from: number; to: number }[] = [];
    let published = false;
    const burst = Number(publisher.last("StartLimitBurst") ?? 5);
    const interval = seconds(publisher.last("StartLimitIntervalSec")) ?? 10;
    for (let n = 0; at !== undefined && n < 100; n++) {
      const start: number = at;
      const recent = tries.filter(({ from }) => from > start - interval);
      if (interval > 0 && recent.length >= burst) break;
      const { ends, after } = outcomes[n % outcomes.length]!;
      const limit = seconds(publisher.last("TimeoutStartSec")) ?? Infinity;
      const to = start + Math.min(ends === "never" ? Infinity : after, limit);
      tries.push({ from: start, to });
      published = ends === "published" && after <= limit;
      const again = !published && publisher.last("Restart") === "on-failure";
      at = again ? to + seconds(publisher.last("RestartSec"))! : undefined;
    }
    return { tries, published };
  }

  // An import that needed a full build left searches on Postgres until someone published (#1167).
  it("publishes by itself every night, and is never at work during the day", () => {
    const outcome = fc.record({
      ends: fc.constantFrom("published" as const, "failed" as const, "never" as const),
      after: fc.integer({ min: 0, max: 600 }),
    });
    const hang = { ends: "never", after: 0 } as const;
    const seen = { published: 0, booted: 0 };
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 0, max: 24 * HOUR - 1 }), { freq: 2 }),
        // A timer can start its service up to a minute late.
        fc.integer({ min: 0, max: 60 }),
        fc.array(outcome, { minLength: 1, maxLength: 8 }),
        (boot, delay, outcomes) => {
          const { tries, published } = night(boot ?? undefined, delay, outcomes);
          for (const { from, to } of tries) {
            expect(from).toBeGreaterThanOrEqual(START);
            expect(to).toBeLessThan(DELIVERIES);
          }
          expect(tries.length).toBeLessThanOrEqual(5);
          if (boot !== null && boot > START) {
            expect(tries).toEqual([]);
            seen.booted++;
            return;
          }
          expect(tries.length).toBeGreaterThan(0);
          const works = [0, 1, 2, 3, 4].some(
            (n) => outcomes[n % outcomes.length]!.ends === "published",
          );
          expect(published).toBe(works);
          if (works) seen.published++;
        },
      ),
      {
        ...runs(200),
        examples: [
          [null, 60, [hang]],
          [null, 0, [hang, hang, hang, hang, { ends: "published", after: 600 }]],
          [12 * HOUR, 0, [{ ends: "published", after: 60 }]],
        ],
      },
    );
    expect(Math.min(seen.published, seen.booted)).toBeGreaterThan(20);
    // The publisher holds no full build back when it is started by name with both paths.
    expect(publisher.command).toEqual(expect.arrayContaining(["dist/db/publish-search.mjs"]));
    expect(publisher.option("--out")).toBe(unit("lcb-searchd.service").option("--snapshot"));
    expect(publisher.option("--socket")).toBe(site.env.LCB_SEARCH_SOCKET);
  }, 300_000);
});

describe.runIf(linux)("deploy/live/services.sh install", () => {
  async function runInstall(options: {
    snapshot?: string;
    activeServices?: boolean;
    failEnable?: boolean;
    failSearchdStart?: number;
    failApiRestart?: number;
    socketNeverBinds?: boolean;
  }) {
    const root = temporaryFolder("lcb-live-services-");
    const current = join(root, "current");
    const app = join(current, "apps/api");
    const varLcb = join(root, "var-lcb");
    const etcLcb = join(root, "etc-lcb");
    const pgConf = join(root, "pg-conf");
    const systemd = join(root, "systemd");
    const runLcb = join(root, "run-lcb");
    const bin = join(root, "bin");
    const calls = join(root, "calls");

    mkdirSync(join(varLcb, "photon/current"), { recursive: true });
    mkdirSync(etcLcb, { recursive: true });
    mkdirSync(pgConf, { recursive: true });
    mkdirSync(systemd, { recursive: true });
    mkdirSync(runLcb, { recursive: true });
    mkdirSync(join(current, "deploy/live"), { recursive: true });
    mkdirSync(join(app, "dist/db"), { recursive: true });
    mkdirSync(join(app, "dist/tools"), { recursive: true });

    writeFileSync(join(etcLcb, "database.env"), "DATABASE_URL=postgresql:///test\n", {
      mode: 0o600,
    });
    writeFileSync(join(current, "deploy/live/postgresql-localcardboard.conf"), "# pg\n");
    writeFileSync(join(current, "deploy/live/lcb-searchd.service"), "[Unit]\n");
    writeFileSync(join(app, "dist/db/publish-search.mjs"), "// publish\n");
    writeFileSync(join(app, "dist/tools/searchd-snapshot.mjs"), "// snapshot\n");
    writeFileSync(calls, "");

    const site = join(varLcb, "search.lcb-snap.bin");
    if (options.snapshot !== undefined) writeFileSync(site, options.snapshot);

    write(
      join(app, "searchd/target/release/lcb-search"),
      `#!/bin/bash
set -eu
echo "lcb-search $*" >>"${calls}"
if [[ $1 == check && $2 == --snapshot ]]; then
  content=$(cat "$3" 2>/dev/null || true)
  [[ $content == LCBNAT07 || $content == LCBNAT08 ]]
  exit $?
fi
exit 9
`,
    );

    const makeSocket = `python3 -c 'import os, socket, sys; p = sys.argv[1]; os.makedirs(os.path.dirname(p), exist_ok=True); s = socket.socket(socket.AF_UNIX); s.bind(p)'`;
    const sock = join(runLcb, "search.sock");
    if (options.activeServices) {
      const made = await bash(`${makeSocket} "${sock}"`, {
        env: { PATH: process.env.PATH },
        cwd: root,
      });
      expect(made.status, made.out).toBe(0);
    }

    const stub = (name: string, body: string) =>
      write(join(bin, name), `#!/bin/bash\nset -eu\n${body}\n`);
    stub(
      "stat",
      `if [[ $1 == -c && $2 == %u && $3 == "${etcLcb}/database.env" ]]; then echo 0; exit 0; fi
if [[ $1 == -c && $2 == %a && $3 == "${etcLcb}/database.env" ]]; then echo 600; exit 0; fi
exec /usr/bin/stat "$@"`,
    );
    stub(
      "install",
      `args=()
while (($#)); do
  case $1 in
    -o|-g) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
exec /usr/bin/install "\${args[@]}"`,
    );
    stub(
      "runuser",
      `while (($#)); do
  if [[ $1 == -- ]]; then shift; break; fi
  shift
done
exec "$@"`,
    );
    stub(
      "systemd-run",
      `while (($#)); do
  case $1 in
    -p) shift 2 ;;
    --*) shift ;;
    *) break ;;
  esac
done
exec "$@"`,
    );
    stub(
      "node",
      `if [[ $1 == dist/tools/searchd-snapshot.mjs && $2 == --out ]]; then
  echo "snapshot-build" >>"${calls}"
  printf '%s' LCBNAT08 >"$3"
  exit 0
fi
exit 9`,
    );
    stub(
      "systemctl",
      `echo "systemctl $*" >>"${calls}"
case $1 in
  enable)
    if [[ "${options.failEnable ? "1" : "0"}" == 1 ]]; then
      echo "Failed to enable unit: Unit file lcb-backup.timer is masked." >&2
      exit 1
    fi
    ;;
  stop)
    if [[ $2 == lcb-searchd.service ]]; then
      if [[ -S "${sock}" ]]; then echo "search-sock-cleared" >>"${calls}"; fi
      rm -f "${sock}"
    fi
    ;;
  start)
    if [[ $2 == lcb-searchd.service ]]; then
      [[ ! -e "${sock}" ]] || { echo "stale socket still present" >&2; exit 1; }
      if (( ${options.failSearchdStart ?? 0} != 0 )); then
        echo "Job for lcb-searchd.service failed." >&2
        exit ${options.failSearchdStart ?? 0}
      fi
      if [[ "${options.socketNeverBinds ? "1" : "0"}" != 1 ]]; then
        ${makeSocket} "${sock}"
        echo "search-sock-bound" >>"${calls}"
      fi
    fi
    ;;
  restart)
    if [[ $2 == lcb-player-api.service ]] && (( ${options.failApiRestart ?? 0} != 0 )); then
      echo "Job for lcb-player-api.service failed." >&2
      exit ${options.failApiRestart ?? 0}
    fi
    ;;
  daemon-reload) ;;
  *) exit 9 ;;
esac`,
    );
    if (options.socketNeverBinds) {
      stub("timeout", `shift; exec /usr/bin/timeout 0.15 "$@"`);
    }
    stub(
      "curl",
      `url=\${!#}
echo "curl $url" >>"${calls}"
case $url in
  http://127.0.0.1:2322/status) echo ok ;;
  http://127.0.0.1:3000/api/health) echo '{"ok":true,"searches":"daemon"}' ;;
  *) exit 7 ;;
esac`,
    );

    const script = repoFile("deploy/live/services.sh")
      .replaceAll("/opt/localcardboard/current", current)
      .replaceAll("/var/lib/lcb", varLcb)
      .replaceAll("/etc/lcb", etcLcb)
      .replaceAll("/etc/postgresql/18/main/conf.d", pgConf)
      .replaceAll("/etc/systemd/system", systemd)
      .replaceAll("/run/lcb", runLcb)
      .replaceAll("/usr/local/bin/node", join(bin, "node"));
    const scriptPath = join(root, "services.sh");
    write(scriptPath, script);

    const result = await bash(`bash "${scriptPath}" install`, {
      cwd: root,
      env: { PATH: `${bin}:${process.env.PATH}` },
    });
    const log = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean);
    return { result, log, snapshot: readFileSync(site, "utf8") };
  }

  it("replaces an active search daemon and API even when an existing LCBNAT07 snapshot passes check", async () => {
    const { result, log, snapshot } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
    });
    expect(result.status, result.out).toBe(0);
    expect(snapshot).toBe("LCBNAT07");
    expect(log).not.toContain("snapshot-build");

    const enableAll = log.findIndex(
      (line) =>
        line.startsWith("systemctl enable ") &&
        !line.includes(" --now ") &&
        line.includes("lcb-searchd.service") &&
        line.includes("lcb-player-api.service") &&
        line.includes("lcb-backup.timer"),
    );
    const stopDaemon = log.indexOf("systemctl stop lcb-searchd.service");
    const clearedSock = log.indexOf("search-sock-cleared");
    const startDaemon = log.indexOf("systemctl start lcb-searchd.service");
    const boundSock = log.indexOf("search-sock-bound");
    const restartApi = log.indexOf("systemctl restart lcb-player-api.service");
    const startOthers = log.findIndex(
      (line) =>
        line.startsWith("systemctl start ") &&
        line.includes("lcb-photon.service") &&
        line.includes("lcb-backup.timer"),
    );
    const startPublish = log.indexOf("systemctl start lcb-search-publish.service");
    const health = log.indexOf("curl http://127.0.0.1:3000/api/health");

    expect(enableAll).toBeGreaterThan(-1);
    expect(startOthers).toBeGreaterThan(enableAll);
    expect(stopDaemon).toBeGreaterThan(startOthers);
    expect(clearedSock).toBeGreaterThan(stopDaemon);
    expect(startDaemon).toBeGreaterThan(clearedSock);
    expect(boundSock).toBeGreaterThan(startDaemon);
    expect(restartApi).toBeGreaterThan(boundSock);
    expect(startPublish).toBeGreaterThan(restartApi);
    expect(health).toBeGreaterThan(startPublish);
  });

  it("rebuilds an unreadable snapshot, then swaps both search daemon and API before publishing", async () => {
    const { result, log, snapshot } = await runInstall({
      snapshot: "CORRUPT",
      activeServices: true,
    });
    expect(result.status, result.out).toBe(0);
    expect(snapshot).toBe("LCBNAT08");
    expect(log).toContain("snapshot-build");
    expect(log).toContain("search-sock-cleared");
    expect(log).toContain("search-sock-bound");
    expect(log.indexOf("systemctl stop lcb-searchd.service")).toBeGreaterThan(
      log.indexOf("snapshot-build"),
    );
    expect(log.indexOf("systemctl restart lcb-player-api.service")).toBeLessThan(
      log.indexOf("systemctl start lcb-search-publish.service"),
    );
  });

  it("bootstraps a fresh install without double-starting the player API", async () => {
    const { result, log, snapshot } = await runInstall({ activeServices: false });
    expect(result.status, result.out).toBe(0);
    expect(snapshot).toBe("LCBNAT08");
    expect(log).toContain("snapshot-build");
    const apiStarts = log.filter(
      (line) =>
        (line.startsWith("systemctl enable --now ") ||
          line.startsWith("systemctl start ") ||
          line.startsWith("systemctl restart ")) &&
        line.includes("lcb-player-api.service"),
    );
    expect(apiStarts).toEqual(["systemctl restart lcb-player-api.service"]);
  });

  it("never stops lcb-searchd when systemctl enable fails (e.g. a masked timer)", async () => {
    const { result, log } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
      failEnable: true,
    });
    expect(result.status).not.toBe(0);
    expect(log).not.toContain("systemctl stop lcb-searchd.service");
    expect(log).not.toContain("search-sock-cleared");
  });

  it("enables and starts/restarts lcb-player-api even if search.sock times out", async () => {
    const { result, log } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
      socketNeverBinds: true,
    });
    expect(result.status).toBe(124);
    expect(
      log.some(
        (line) => line.startsWith("systemctl enable ") && line.includes("lcb-player-api.service"),
      ),
    ).toBe(true);
    expect(log).toContain("systemctl restart lcb-player-api.service");
    expect(
      log.some(
        (line) => line.startsWith("systemctl start ") && line.includes("lcb-photon.service"),
      ),
    ).toBe(true);
    expect(log).not.toContain("systemctl start lcb-search-publish.service");
    expect(log).not.toContain("curl http://127.0.0.1:3000/api/health");
  });

  it("still starts Photon, timers, and API when lcb-searchd start fails, then exits before publish", async () => {
    const { result, log } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
      failSearchdStart: 3,
    });
    expect(result.status).toBe(3);
    expect(
      log.some(
        (line) =>
          line.startsWith("systemctl start ") &&
          line.includes("lcb-photon.service") &&
          line.includes("lcb-backup.timer") &&
          line.includes("lcb-watchdog.timer"),
      ),
    ).toBe(true);
    expect(log).toContain("systemctl restart lcb-player-api.service");
    expect(log).not.toContain("systemctl start lcb-search-publish.service");
    expect(log).not.toContain("curl http://127.0.0.1:3000/api/health");
  });

  it("still starts Photon, timers, and lcb-searchd when lcb-player-api restart fails, then exits before publish", async () => {
    const { result, log } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
      failApiRestart: 4,
    });
    expect(result.status).toBe(4);
    expect(
      log.some(
        (line) =>
          line.startsWith("systemctl start ") &&
          line.includes("lcb-photon.service") &&
          line.includes("lcb-backup.timer") &&
          line.includes("lcb-watchdog.timer"),
      ),
    ).toBe(true);
    expect(log).toContain("systemctl start lcb-searchd.service");
    expect(log).toContain("search-sock-bound");
    expect(log).not.toContain("systemctl start lcb-search-publish.service");
    expect(log).not.toContain("curl http://127.0.0.1:3000/api/health");
  });

  it("submits every independent unit job and keeps the first error code when both searchd and API fail", async () => {
    const { result, log } = await runInstall({
      snapshot: "LCBNAT07",
      activeServices: true,
      failSearchdStart: 5,
      failApiRestart: 6,
    });
    expect(result.status).toBe(5);
    expect(
      log.some(
        (line) =>
          line.startsWith("systemctl start ") &&
          line.includes("lcb-photon.service") &&
          line.includes("lcb-backup.timer"),
      ),
    ).toBe(true);
    expect(log).toContain("systemctl start lcb-searchd.service");
    expect(log).toContain("systemctl restart lcb-player-api.service");
    expect(log).not.toContain("systemctl start lcb-search-publish.service");
    expect(log).not.toContain("curl http://127.0.0.1:3000/api/health");
  });
});

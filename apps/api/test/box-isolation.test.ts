import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { onLinux } from "./linux-only";

const linux = onLinux("box-isolation.test.ts", "box.sh");

let root: string;
let state: string;
let home: string;
let bin: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-box-")));
  state = join(root, "podman");
  home = join(root, "runs");
  bin = join(root, "bin");
  mkdirSync(bin);
  const fakePodman = readFileSync(new URL("./fixtures/fake-podman.sh", import.meta.url));
  writeFileSync(join(bin, "podman"), fakePodman, { mode: 0o755 });
});

beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
  mkdirSync(join(state, "containers"), { recursive: true });
  mkdirSync(join(state, "networks"));
  mkdirSync(join(state, "cgroup"));
  const cgroup = { "memory.max": "4294967296", "memory.swap.max": "0", "cpu.max": "200000 100000" };
  for (const [file, value] of Object.entries(cgroup))
    writeFileSync(join(state, "cgroup", file), `${value}\n`);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

type Options = { cwd?: string; script?: string; env?: Record<string, string | undefined> };

function checkout(path: string) {
  const folder = join(root, path);
  mkdirSync(join(folder, "deploy/check"), { recursive: true });
  copyFileSync(
    new URL("../../../deploy/check/box.sh", import.meta.url),
    join(folder, "deploy/check/box.sh"),
  );
  writeFileSync(join(folder, "who"), path);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: folder, env: gitFixtureEnv(), stdio: "ignore" });
  git("init", "-q", "--template=");
  git("commit", "-q", "--allow-empty", "-m", "fixture");

  function box(args: string[], options: Options = {}) {
    const result = spawnSync("bash", [options.script ?? "deploy/check/box.sh", ...args], {
      cwd: options.cwd ?? folder,
      env: {
        ...gitFixtureEnv(),
        PATH: `${bin}:${process.env.PATH}`,
        LCB_BOX_HOME: home,
        FAKE_PODMAN: state,
        ...options.env,
      },
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout + result.stderr };
  }
  function passes(args: string[], options?: Options) {
    const result = box(args, options);
    expect(result.code, result.out).toBe(0);
    return result.out;
  }
  function names(options?: Options) {
    const [, name, evidence] = /^Box: (\S+)\. Evidence: (.+)\.$/m.exec(passes(["help"], options))!;
    return { box: name!, evidence: evidence! };
  }
  return { box, passes, names };
}

const containers = () => readdirSync(join(state, "containers")).sort();
const networks = () => readdirSync(join(state, "networks")).sort();

describe.runIf(linux)("box.sh's box for each checkout", () => {
  it("runs its own build if a sibling changes the tag before the box starts", () => {
    const own = checkout("retagged");
    own.passes(["up"], { env: { FAKE_PODMAN_RETAG: "1" } });
    expect(own.passes(["exec", "cat image"])).toBe("built-here\n");
    own.passes(["down"]);
  });

  it("keeps two checkouts with the same folder name apart through up, exec, outside and down", () => {
    const first = checkout("primary/Same-name");
    const second = checkout("sibling/Same-name");

    expect(first.passes(["up"])).toContain("systemd: running");
    expect(first.passes(["exec", "cat checkout/who; echo A > marker"])).toBe("primary/Same-name");
    first.passes(["outside", "true"], { env: { FAKE_PODMAN_HELPER_STAYS: "1" } });
    const firstContainers = containers();
    const firstNetworks = networks();
    const firstEvidence = readdirSync(first.names().evidence);
    expect(firstContainers).toHaveLength(2);
    expect(firstEvidence).toEqual(["01-up.txt"]);

    const before = second.box(["exec", "cat checkout/who marker"]);
    expect(before.code, before.out).toBe(1);
    expect(before.out).toContain("is not up");
    expect(before.out).not.toContain("primary");

    expect(second.passes(["up"])).toContain("systemd: running");
    expect(second.passes(["exec", "cat checkout/who; test ! -e marker"])).toBe("sibling/Same-name");
    expect(second.names().evidence).not.toBe(first.names().evidence);
    expect(readdirSync(second.names().evidence)).toEqual(["01-up.txt"]);

    second.passes(["down"]);
    expect(containers()).toEqual(firstContainers);
    expect(networks()).toEqual(firstNetworks);
    expect(first.passes(["exec", "cat checkout/who marker"])).toBe("primary/Same-nameA\n");
    expect(readdirSync(first.names().evidence)).toEqual(firstEvidence);

    first.passes(["down"]);
    expect(containers()).toEqual([]);
    expect(networks()).toEqual([]);
  });

  it("names each box and evidence folder for the whole path, case and punctuation included", () => {
    const long = "Long-Checkout-Name".repeat(11);
    const all = [
      "a/Same-name",
      "b/Same-name",
      "a/same_name",
      "a/same-name",
      "a/SAME.NAME",
      "a/same name",
      `a/${long}-1`,
      `a/${long}-2`,
    ].map((path) => checkout(path).names());
    const boxes = all.map(({ box }) => box);
    const folders = all.map(({ evidence }) => dirname(evidence));

    expect(new Set(boxes).size).toBe(all.length);
    expect(new Set(folders).size).toBe(all.length);
    for (const box of boxes) {
      expect(box).toMatch(/^lcb-box-[a-z0-9_]{1,24}-[0-9a-f]{16}$/);
      expect(box).not.toMatch(/^lcb-box-[a-z0-9_]+$/);
    }
    for (const [i, { evidence }] of all.entries()) {
      expect(evidence).toBe(join(home, boxes[i]!.slice("lcb-box-".length), "evidence"));
    }
    expect(boxes[0]).toMatch(/^lcb-box-same_name-/);
  });

  it("finds the same box from any folder, link and locale", () => {
    const copy = checkout("d/Mixed-Case.Name");
    const link = join(root, "d/link");
    symlinkSync(join(root, "d/Mixed-Case.Name"), link);
    const { box } = copy.names();
    const elsewhere: Options[] = [
      { cwd: join(root, "d/Mixed-Case.Name/deploy"), script: "check/box.sh" },
      { cwd: "/", script: join(root, "d/Mixed-Case.Name/deploy/check/box.sh") },
      { cwd: link, script: join(link, "deploy/check/box.sh") },
      { env: { LC_ALL: "C" } },
      { env: { LC_ALL: "tr_TR.UTF-8" } },
    ];
    for (const options of elsewhere)
      expect(copy.names(options).box, JSON.stringify(options)).toBe(box);
  });

  it.each([
    ["e/Same-name", "same_name"],
    [`f/${"Old-Box".repeat(9)}`, "old_box".repeat(9)],
  ])(
    "leaves a box the older folder-only naming made for %s alone, and says where to read about it",
    (path, folder) => {
      const oldBox = `lcb-box-${folder}`;
      mkdirSync(join(state, "containers", oldBox, "root"), { recursive: true });
      writeFileSync(join(state, "containers", oldBox, "labels"), `lcb.box=${oldBox}\n`);
      writeFileSync(join(state, "containers", oldBox, "root/marker"), "keep me");
      mkdirSync(join(state, "networks", `${oldBox}-net`));
      writeFileSync(join(state, "networks", `${oldBox}-net`, "labels"), `lcb.box=${oldBox}\n`);
      mkdirSync(join(home, folder, "evidence"), { recursive: true });
      writeFileSync(join(home, folder, "evidence/01-up.txt"), "kept");
      const copy = checkout(path);
      const other = checkout(join(dirname(path), "Other-name"));

      const before = copy.box(["exec", "cat marker"]);
      expect(before.code, before.out).toBe(1);
      expect(before.out).toContain("is not up");
      expect(before.out).not.toContain("keep me");
      expect(before.out).toContain(oldBox);
      expect(before.out).toContain("docs/agents/server.md");
      expect(other.box(["exec", "true"]).out).not.toContain(oldBox);

      expect(copy.passes(["up"])).toContain(oldBox);
      copy.passes(["exec", "test ! -e marker"]);
      expect(copy.passes(["down"])).toContain(oldBox);

      expect(containers()).toEqual([oldBox]);
      expect(networks()).toEqual([`${oldBox}-net`]);
      expect(readFileSync(join(state, "containers", oldBox, "root/marker"), "utf8")).toBe(
        "keep me",
      );
      expect(readdirSync(join(home, folder, "evidence"))).toEqual(["01-up.txt"]);
    },
  );

  it("never adopts an older box, even if its checkout was named after this box", () => {
    const copy = checkout("g/my-api");
    const named = copy
      .names()
      .box.replace(/-/g, "_")
      .replace(/^lcb_box_/, "lcb-box-");
    mkdirSync(join(state, "containers", named, "root"), { recursive: true });
    writeFileSync(join(state, "containers", named, "labels"), `lcb.box=${named}\n`);

    expect(copy.box(["exec", "true"]).out).toContain("is not up");
    copy.passes(["up"]);
    copy.passes(["down"]);
    expect(containers()).toEqual([named]);
  });
});

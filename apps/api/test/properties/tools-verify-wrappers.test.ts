import { readdirSync } from "node:fs";
import { join } from "node:path";
import fc, { type Arbitrary } from "fast-check";
import { describe, expect, it } from "vitest";
import { runs } from "./runs";
import { REPO, repoFile } from "./tools-deploy-b-scripts";
import {
  command,
  COMMANDS,
  flat,
  isTestArgv,
  isTestCommand,
  line,
  plainCommand,
  quote,
  some,
  unwrap,
  words,
} from "./tools-verify-lines";

// Each program's options as its manual lists them: alone, then with a value. A long one can
// be cut short, as --kill is here.
const VALUES = ["5", "npm", "test", "env", "KILL", "FOO=1", "-5"];
const WRAPPERS: Record<string, { alone?: string; valued?: string; operands?: string[] }> = {
  builtin: {},
  chrt: {
    alone: "-b -o -v --batch --other",
    valued: "-T -P -D --sched-runtime --sched-deadline",
    operands: ["0", "15"],
  },
  command: { alone: "-p" },
  exec: { alone: "-c -l", valued: "-a" },
  flock: {
    alone: "-s -x -n -o -F --shared --verbose",
    valued: "-w -E --wait --timeout --conflict-exit-code --time",
    operands: ["/tmp/lock", "npm"],
  },
  ionice: { alone: "-t --ignore", valued: "-c -n --class --classdata" },
  nice: { valued: "-n --adjustment" },
  nohup: {},
  setsid: { alone: "-c -f -w --fork" },
  stdbuf: { valued: "-i -o -e --input --output --error --out" },
  strace: {
    alone: "-f -q --follow-forks --summary",
    valued: "-e -o -s -E --output --trace --string-limit",
  },
  sudo: {
    alone: "-n -E -H -S -k --set-home --login --non-interactive",
    valued: "-u -g -C -D -h -p -r -t -U --user --group --chdir --prompt",
  },
  "systemd-run": {
    alone: "-q -G --user --scope --collect",
    valued: "-p -u -E --property --unit --slice --working-directory",
  },
  taskset: { alone: "-a -c --cpu-list", operands: ["0x1", "0-3", "npm"] },
  time: { alone: "-p -v --portability", valued: "-f -o --format --output" },
  timeout: {
    alone: "-v --foreground --preserve-status",
    valued: "-k -s --kill-after --signal --kill --sig",
    operands: ["5", "0.5s", "600"],
  },
  xargs: {
    alone: "-0 -r -t -x --null --verbose",
    valued: "-a -d -E -I -L -n -P -s --arg-file --delimiter --max-args --max-procs --max-a",
  },
};
const list = (names = "") => names.split(" ").filter(Boolean);
/** Valid options in every form: -k 5, -k5, -vk 5, --opt 5 and --opt=5. */
function options(alone: string[], valued: string[]) {
  const letters = (names: string[]) => names.filter((name) => /^-\w$/.test(name));
  const long = (names: string[]) => names.filter((name) => name.startsWith("--"));
  const value = some(...VALUES);
  const forms: Arbitrary<string[]>[] = [
    ...long(alone).map((name) => fc.constant<string[]>([name])),
    ...long(valued).map((name) =>
      fc.tuple(value, fc.boolean()).map(([v, next]) => (next ? [name, v] : [`${name}=${v}`])),
    ),
    fc
      .record({
        flags: fc.shuffledSubarray(letters(alone).map((name) => name[1]!)),
        last: fc.option(some(...(letters(valued).length ? letters(valued) : [""]))),
        value,
        next: fc.boolean(),
      })
      .map(({ flags, last, value: v, next }) => {
        const cluster = `-${flags.join("")}${last?.slice(1) ?? ""}`;
        if (cluster === "-") return [];
        if (!last) return [cluster];
        return next ? [cluster, v] : [cluster + v];
      }),
  ];
  return flat(fc.oneof(...forms), 3);
}
const path = some("", "", "/usr/bin/", "./");
const setting = fc
  .tuple(some("A", "_b2", "PATH"), some("=", "+="), some("", "1", "a=b", "npm test", "$x"))
  .map((parts) => parts.join(""));
const wrapper = some(...Object.keys(WRAPPERS)).chain((name) => {
  const { alone, valued, operands } = WRAPPERS[name]!;
  return fc
    .record({
      path,
      options: options(list(alone), list(valued)),
      dashes: fc.boolean(),
      operand: operands ? some(...operands).map((word) => [word]) : fc.constant([]),
      // Some builds of timeout and flock also take -- after their operand.
      dashesAfter: operands ? fc.boolean() : fc.constant(false),
      settings: name === "sudo" ? fc.array(setting, { maxLength: 2 }) : fc.constant([]),
    })
    .map((parts) => [
      parts.path + name,
      ...parts.options,
      ...(parts.dashes ? ["--"] : []),
      ...parts.operand,
      ...(parts.dashesAfter ? ["--"] : []),
      ...parts.settings,
    ]);
});

// The options of env in the two versions Linux ships.
const ENV = {
  alone: { "ignore-environment": "i", null: "0", debug: "v", "list-signal-handling": "" },
  optional: { "ignore-signal": "", "default-signal": "", "block-signal": "" },
  valued: { chdir: "C", "env0-from": "", file: "f", unset: "u", argv0: "a" },
  split: { "split-string": "S" },
  exit: { help: "h", version: "V" },
};
const longNames = (group: Record<string, string>) => Object.keys(group).map((name) => `--${name}`);
const shortNames = (group: Record<string, string>) =>
  Object.values(group).flatMap((name) => (name ? [`-${name}`] : []));
const envOptions = options(
  [
    ...shortNames(ENV.alone),
    ...longNames({ ...ENV.alone, ...ENV.optional }),
    ...longNames(ENV.optional).map((name) => `${name}=INT`),
  ],
  [...shortNames(ENV.valued), ...longNames(ENV.valued)],
);
const envSetting = fc
  .tuple(
    fc.string({ unit: some(..."Ab1._-/ é+"), maxLength: 5 }).filter((name) => !/^-/.test(name)),
    some("", "1", "a=b", "npm test"),
  )
  .map(([name, value]) => `${name}=${value}`);
const envWrapper = fc
  .tuple(path, envOptions, some([], [], ["--"], ["-"]), fc.array(envSetting, { maxLength: 4 }))
  .map(([at, before, dashes, settings]) => [`${at}env`, ...before, ...dashes, ...settings]);

describe("a command behind other programs", () => {
  // Each program that hid the tests was a bug of its own: nohup and exec (#783), sudo and
  // flock (LCB-244), options that take the next word (#404, #811), A+=1 (LCB-244).
  it("is found past every stack of wrappers, options and settings", () => {
    fc.assert(
      fc.property(
        fc.array(setting, { maxLength: 3 }),
        flat(fc.oneof({ arbitrary: wrapper, weight: 4 }, envWrapper), 3),
        command,
        (settings, stack, { argv, tests }) => {
          expect(unwrap([...settings, ...stack, ...argv])).toEqual({ words: argv });
          expect(isTestArgv([...settings, ...stack, ...argv])).toBe(tests);
        },
      ),
      {
        ...runs(600),
        examples: [
          [["A+=1"], [], COMMANDS[0]!],
          [[], ["exec", "-cla", "x"], COMMANDS[0]!],
        ],
      },
    );
  });

  it("is found past env's options and any word with an equals sign", () => {
    fc.assert(
      fc.property(envWrapper, command, (env, { argv, tests }) => {
        expect(unwrap([...env, ...argv])).toEqual({ words: argv });
        expect(isTestArgv([...env, ...argv])).toBe(tests);
      }),
      runs(300),
    );
  });

  // env takes --uns for --unset, but not --i, which fits two (#845). Every prefix there is.
  it("is found behind each prefix of env's long options that fits only one", () => {
    const groups = Object.entries(ENV).flatMap(([kind, group]) =>
      Object.keys(group).map((name) => ({ kind, name })),
    );
    let fitsOne = 0;
    for (const { kind, name } of groups) {
      for (let length = 1; length <= name.length; length++) {
        const prefix = name.slice(0, length);
        const fits = groups.filter((other) => other.name.startsWith(prefix));
        const one = fits.length === 1 || prefix === name;
        if (one) fitsOne++;
        const forms: [string[], string[]][] = [
          [["alone", "optional"], [`--${prefix}`]],
          [["valued", "optional"], [`--${prefix}=x`]],
          [["valued"], [`--${prefix}`, "npm"]],
        ];
        for (const { argv, tests } of COMMANDS) {
          for (const [kinds, option] of forms) {
            if (!kinds.includes(kind)) continue;
            expect(isTestArgv(["env", ...option, ...argv]), option.join(" ")).toBe(one && tests);
          }
          if (kind === "split") {
            const split = `--${prefix}=` + argv.map(quote).join(" ");
            expect(isTestArgv(["env", split]), split).toBe(one && tests);
          }
          if (kind === "exit") expect(isTestArgv(["env", `--${prefix}`, ...argv])).toBe(false);
        }
      }
    }
    expect(fitsOne).toBeGreaterThan(80);
  });

  it("never runs once env is asked for its help or version", () => {
    const exit = some("--help", "--version", "--vers", "--h", "-V", "-h", "-iV", "-S--version x");
    fc.assert(
      fc.property(envOptions, exit, envOptions, command, (before, asked, after, { argv }) => {
        expect(isTestArgv(["env", ...before, asked, ...after, ...argv])).toBe(false);
      }),
      runs(200),
    );
  });

  // Inside env -S, quotes and \_ group words as in a shell, but ; and | are plain text (#845).
  it("is found when env -S splits it from one string, where ; and | are ordinary text", () => {
    const joined = fc.array(
      fc.record({
        as: some("bare", "single", "double"),
        gap: some(" ", "  ", "\t", "\n", "\\_", " \\_"),
      }),
      { minLength: 1, maxLength: 6 },
    );
    const inString = (argv: string[], how: { as: string; gap: string }[]) =>
      argv
        .map((word, i) => {
          const { as, gap } = how[i % how.length]!;
          const escaped = word.replaceAll(/["\\$#']/g, "\\$&");
          let text = `"${word.replaceAll(/["\\$]/g, "\\$&").replaceAll(" ", as === "double" ? "\\_" : " ")}"`;
          if (as === "single") text = `'${word.replaceAll(/['\\]/g, "\\$&")}'`;
          if (as === "bare" && word && !/\s/.test(word)) text = escaped;
          return (i ? gap : "") + text;
        })
        .join("");
    const words_ = fc.oneof(
      command,
      fc
        .tuple(plainCommand, some(";", "|", "&&", "x;", "#", ">out"))
        .map(([{ argv }, mark_]) => ({ argv: ["echo", mark_, ...argv], tests: false })),
    );
    const attach = some<(text: string) => string[]>(
      (text) => ["-S", text],
      (text) => [`-S${text}`],
      (text) => ["-iS", text],
      (text) => ["-u", "npm", `-vS${text}`],
      (text) => [`--split-string=${text}`],
      (text) => ["--split", text],
    );
    fc.assert(
      fc.property(
        words_,
        joined,
        attach,
        fc.nat(6),
        some("", " # npm test", "\\c npm test", " #\n"),
        ({ argv, tests }, how, option, cut, end) => {
          // The words after the string follow the ones it splits into.
          const inside = argv.slice(0, Math.max(1, cut));
          const env = ["env", ...option(inString(inside, how) + end), ...argv.slice(inside.length)];
          expect(unwrap(env)).toEqual({ words: argv });
          expect(isTestArgv(env)).toBe(tests);
        },
      ),
      runs(300),
    );
    // Each string can hold another -S.
    for (const { argv, tests } of COMMANDS) {
      const nested = (inside: string) => `-S ${quote(inside)}`;
      const line = argv.map((word) => `"${word.replaceAll(/["\\$]/g, "\\$&")}"`).join(" ");
      if (line.includes("'")) continue;
      expect(isTestArgv(["env", "-S", nested(line)]), line).toBe(tests);
    }
    for (const broken of ["npm 'test", 'npm "test', "npm test\\", "npm test $X", "npm \\q test"]) {
      expect(isTestArgv(["env", "-S", broken]), broken).toBe(false);
    }
  });

  // rbash and busybox sh went unknown (#845), as did bash --rcfile x -c (LCB-244).
  it("is found in the line any shell runs with -c, whatever options come with it", () => {
    const shells = ["sh", "bash", "dash", "zsh", "rbash", "ksh", "mksh", "ash", "fish"];
    const shell = fc.oneof(
      fc.tuple(some("", "/bin/", "./"), some(...shells)).map(([at, name]) => [at + name]),
      some(["busybox", "sh"], ["/bin/busybox", "ash"], ["nohup", "busybox", "sh"]),
    );
    const other = some("mybash", "sh2", "bash.bak", "echo", "ssh", "./sh/run").map((name) => [
      name,
    ]);
    const long = some(["--norc"], ["--rcfile", "x"], ["--init-file", "npm"], ["--login"]);
    const short = some(["-e"], ["-xu"], ["+e"], ["-o", "pipefail"], ["-euo", "test"], ["-O", "x"]);
    fc.assert(
      fc.property(
        fc.oneof({ arbitrary: shell, weight: 4 }, other),
        flat(long, 2),
        flat(short, 2),
        some(["-c"], ["-ec"], ["-lc"], ["-c", "-x"], ["-oc", "pipefail"]),
        some([], [], ["-"], ["--"]),
        line,
        some([], ["npm", "test"]),
        (name, before, flags, c, dash, { text, tests }, extra) => {
          const known = shells.includes(name.at(-1)!.replace(/^.*\//, ""));
          const argv = [...name, ...before, ...flags, ...c, ...dash, text, ...extra];
          expect(isTestArgv(argv)).toBe(known && tests);
          // Without -c the line would be a script's name.
          expect(isTestArgv([...name, ...before, ...flags, ...dash, text])).toBe(false);
        },
      ),
      runs(300),
    );
  });
});

// The rest each run a line of the shell, not the words after them.
describe("a line given to a program that starts a shell for it", () => {
  it("is found after eval, watch and flock -c, in one word or several", () => {
    const starts: [string[], (text: string) => string[]][] = [
      [["eval"], (text) => [text]],
      [["eval", "--"], (text) => [text]],
      [["builtin", "eval"], (text) => [text]],
      [["watch", "-n", "5", "-t"], (text) => [text]],
      [["watch", "--interval=5", "--"], (text) => [text]],
      [["flock", "-n", "lock", "-c"], (text) => [text]],
      [["eval"], words],
      [["watch", "-d"], words],
    ];
    fc.assert(
      fc.property(some(...starts), line, plainCommand, ([start, write], whole, plain) => {
        const inOneWord = write("a b").length === 1;
        const { text, tests } = inOneWord
          ? whole
          : { text: plain.argv.join(" "), tests: plain.tests };
        expect(isTestArgv([...start, ...write(text)])).toBe(tests);
      }),
      runs(200),
    );
    expect(isTestArgv(["watch", "-x", "npm", "test"])).toBe(true);
    expect(isTestArgv(["watch", "--exec", "echo", "; npm test"])).toBe(false);
  });
});

describe("a package manager's command", () => {
  const FLAGS = [
    ...[["-s"], ["--silent"], ["--if-present"], ["--prefix", "/tmp/Local Cardboard"]],
    ...[["--prefix=test"], ["-w", "test"], ["--workspace", "apps/api"], ["-C", "npm"], ["-C=x"]],
  ];
  // pnpm's -w takes no value, so the word after it is the command.
  const flagsOf = (program: string) =>
    flat(some(...FLAGS.filter(([flag]) => program !== "pnpm" || flag !== "-w")), 3);
  const VERBS: Record<string, boolean> = {
    ...{ test: true, "run test": true, "run-script test": true },
    ...{ "run t": false, "run tst": false, "run test:x": false, "run web:test": false },
    ...{ "t-shirt": false, "run search": false, tests: false, run: false, "install test": false },
    "exec test": false,
  };
  // npm t and npm run-script test got past the check (#404), as did bun run test (#667).
  it("starts the tests only by the test script's own names", () => {
    for (const program of ["npm", "pnpm", "yarn", "bun"]) {
      const short = program === "npm" || program === "pnpm";
      const verbs = { ...VERBS, t: short, tst: short, "install-test": true };
      const flags = flagsOf(program);
      for (const [verb, tests] of Object.entries(verbs)) {
        fc.assert(
          fc.property(path, fc.array(flags, { minLength: 3, maxLength: 3 }), (at, between) => {
            const [first, second] = words(verb);
            const argv = [at + program, ...between[0]!, first!, ...between[1]!];
            if (second) argv.push(second, ...between[2]!);
            expect(isTestArgv(argv)).toBe(tests);
            expect(isTestCommand(argv.map(quote).join(" "))).toBe(tests);
          }),
          runs(10),
        );
      }
    }
  });

  // Each of these started the tests on a verification copy, and only the tests' own check of
  // the database's name stopped them.
  it.each([
    ...["npm exec vitest run", "npm exec -- vitest run", "npm x vitest run", "npx vitest@latest"],
    ...["npm it", "npm cit", "npm install-test", "npm tes", "npm rum test", "npm run-s test"],
    ...["npm run audit:tests", "npx tsx src/tools/test-audit.ts", "node --run test"],
    ...["bun audit:tests", "bun --bun audit:tests", "pnpm audit:tests", "yarn audit:tests"],
    ...["bun --eval=1 test", "bun run -e 1 test", "bun --no-install test"],
    ...["node --run=test -- pools", "node --enable-source-maps --run audit:tests"],
    ...["bunx vitest run", "bunx --bun vitest run", "bun x vitest run", "bun vitest run"],
    ...["bun run vitest run", "bun run --bun test", "bun ./node_modules/vitest/vitest.mjs"],
    ...["npx tsx node_modules/vitest/vitest.mjs run", "tsx node_modules/vitest/vitest.mjs run"],
    ...["tsx watch node_modules/.bin/vitest", "node ../../node_modules/vitest/dist/cli.js run"],
    ...["pnpm vitest", "pnpm exec vitest", "pnpm dlx vitest", "pnpm -w test", "pnpm -r run test"],
    ...["yarn vitest", "yarn run vitest", "corepack pnpm test"],
    ...["npm --loglevel silent test", "npm --unheard-of x test", "npm run --unheard-of x test"],
    // The shell fills in the name, so it could be the tests'.
    ...["npm $(echo test)", "npm run $SCRIPT", "npx $TOOL run", "bun run ${SCRIPT}"],
  ])("is refused: %s", (command) => {
    expect(isTestCommand(command)).toBe(true);
    expect(isTestArgv(["bash", "-c", command])).toBe(true);
    if (!command.includes("$")) expect(isTestArgv(words(command))).toBe(true);
  });

  it("is refused when its line after -c starts the tests", () => {
    for (const start of [
      "npx -c",
      "npm exec -c",
      "npm exec --call",
      "npx -y --call",
      "npx -yc",
      "pnpm exec -c",
    ]) {
      expect(isTestArgv([...words(start), "cd apps/api && npm test"]), start).toBe(true);
      expect(isTestArgv([...words(start), "echo npm test"]), start).toBe(false);
    }
    expect(isTestArgv(["npx", "--call=vitest run"])).toBe(true);
    expect(isTestArgv(["npx", "-c=vitest run"])).toBe(true);
  });

  // A check that refuses too much would stop the work a copy is for.
  it("is let through for every other script of the repo and every command in the recipes", () => {
    const scripts = ["package.json", "apps/api/package.json"].flatMap((file) =>
      Object.keys((JSON.parse(repoFile(file)) as { scripts: object }).scripts),
    );
    const others = scripts.filter((name) => name !== "test" && name !== "audit:tests");
    expect(others.length).toBeGreaterThan(40);
    for (const name of others) {
      for (const start of ["npm run", "npm run -s", "npm --prefix apps/api run", "bun run"]) {
        const argv = [...words(start), name, "--", "npm", "test"];
        expect(isTestArgv(argv), argv.join(" ")).toBe(false);
      }
    }
    const folder = ".agents/skills/verify-localcardboard";
    const recipes = readdirSync(join(REPO, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .flatMap((file) =>
        [...repoFile(join(folder, file)).matchAll(/\$V run \S+ -- ([^`\n]+)/g)].map(
          ([, rest]) => rest!,
        ),
      );
    expect(recipes.length).toBeGreaterThan(50);
    expect(recipes.filter(isTestCommand)).toEqual([]);
    for (const command of [
      ...[
        "npm install",
        "npm ci",
        "npm exec tsc",
        "npx tsx src/tools/deck-bench.ts",
        "bun install",
      ],
      ...["bunx knip", "node deploy/check/flood.mjs", "node --import tsx src/x.ts test", "npm run"],
      ...["npm run --no-color build -- test", "npm -g ls vitest", "npm --json ls vitest"],
      ...["bun -e 'console.log(`${1 + 1} shops`)'", "bun --print '`$`' test"],
      ...[
        "node -e 1 vitest",
        "psql -c 'SELECT 1'",
        "grep -r 'npm test' docs",
        "cat vitest.config.ts",
      ],
    ]) {
      expect(isTestCommand(command), command).toBe(false);
    }
  });

  it("starts Vitest only as the program that npx or node runs", () => {
    const vitest = some("vitest", "./node_modules/.bin/vitest", "node_modules/vitest/vitest.mjs");
    const other = some("prettier", "vitest-old", "x/vitest.config.ts", "eslint");
    const nodeFlags = flat(
      some(["--import", "tsx"], ["-r", "vitest"], ["--enable-source-maps"], ["--env-file=x"]),
      2,
    );
    const npxFlags = flat(some(["-y"], ["--package", "vitest"], ["-p", "tsx"], ["--"]), 2).map(
      // Everything after -- belongs to the program.
      (all) => [...all.filter((word) => word !== "--"), ...(all.includes("--") ? ["--"] : [])],
    );
    fc.assert(
      fc.property(
        fc.oneof({ arbitrary: vitest, weight: 2 }, other),
        nodeFlags,
        npxFlags,
        path,
        some([], ["run"], ["vitest"]),
        (program, forNode, forNpx, at, rest) => {
          const tests = /(^|\/)vitest(\.mjs)?$/.test(program);
          const node = [`${at}node`, ...forNode, program, ...rest];
          expect(isTestArgv([program, ...rest])).toBe(tests);
          expect(isTestArgv(node)).toBe(tests);
          expect(isTestArgv([`${at}npx`, ...forNpx, program, ...rest])).toBe(tests);
          expect(isTestArgv(["npx", ...forNpx, ...node])).toBe(tests);
          expect(isTestArgv(["node", ...forNode, "-e", "1", program])).toBe(false);
          expect(isTestArgv(["echo", program, ...rest])).toBe(false);
        },
      ),
      runs(200),
    );
  });
});

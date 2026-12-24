import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { RuleTester } from "oxlint/plugins-dev";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runs } from "./runs";

const ROOT = join(import.meta.dirname, "../../../..");

// What server code reaches only through createHttpClient (LOC-64, LOC-125).
const NETWORK = ["fetch", "XMLHttpRequest", "EventSource", "navigator.sendBeacon"];
const GLOBAL_OBJECTS = ["globalThis", "window", "self", "global"];

type Rule = Parameters<RuleTester["run"]>[1];
type Options = { name: string; message: string }[];

let rule: Rule;
let options: Options;
const { describe: describeRule, it: itRule } = RuleTester;

beforeAll(async () => {
  const load = async (path: string): Promise<unknown> => import(join(ROOT, path));
  const plugin = (await load("tools/lint/oxlint-local-rules.mjs")) as {
    default: { rules: Record<string, Rule> };
  };
  const config = (await load("oxlint.config.ts")) as {
    default: { overrides: { rules: Record<string, [string, ...Options] | undefined> }[] };
  };
  rule = plugin.default.rules["restricted-globals"]!;
  const settings = config.default.overrides.flatMap(
    ({ rules }) => rules["local/restricted-globals"] ?? [],
  );
  options = settings.filter((setting) => typeof setting !== "string");
  RuleTester.describe = (_name, run) => run();
  RuleTester.it = (_name, run) => run();
});

afterAll(() => {
  RuleTester.describe = describeRule;
  RuleTester.it = itRule;
});

/** The restricted names the rule reports in a program, in order. */
function reported(program: string): string[] {
  const found: string[] = [];
  const { create } = rule as { create: (context: object) => object };
  const watched = {
    ...rule,
    create(context: object) {
      const report = ({ message }: { message: string }) =>
        void found.push(/'(.+?)'/.exec(message)![1]!);
      return create(Object.create(context, { report: { value: report } }) as object);
    },
  } as Rule;
  new RuleTester({ languageOptions: { sourceType: "module" } }).run("local", watched, {
    valid: [{ code: typescript(program), filename: "call.ts", options }],
    invalid: [],
  });
  return found.sort();
}

// A program is written once for the linter and for running it: «…» is what only TypeScript
// reads, such as a cast, and ‹…› what only the run reads.
const typescript = (program: string) => program.replaceAll(/‹[^›]*›/g, "").replaceAll(/[«»]/g, "");
const javascript = (program: string) => program.replaceAll(/«[^»]*»/g, "").replaceAll(/[‹›]/g, "");

// Has every member, like a page object that a test passes around under the name window.
const local: unknown = new Proxy(() => local, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => "local" : local),
});

/** The restricted names a program takes from the real global object as it runs, in order. */
function taken(program: string): string[] {
  const found: string[] = [];
  const watch = (holder: object, key: string, name: string) =>
    Object.defineProperty(holder, key, {
      get() {
        found.push(name);
        return function () {};
      },
    });
  const navigator = watch({ userAgent: "test" }, "sendBeacon", "navigator.sendBeacon");
  const root: Record<string, unknown> = { navigator };
  for (const name of NETWORK) if (!name.includes(".")) watch(root, name, name);
  for (const name of GLOBAL_OBJECTS) root[name] = root;
  const scope = Object.create(root, {
    ...{ local: { value: local }, yes: { value: true }, no: { value: false } },
  }) as object;
  const body = `with (scope) { (function () { "use strict"; ${javascript(program)} })(); }`;
  (new Function("scope", body) as (scope: object) => void)(scope);
  return found.sort();
}

/** Code that ends up with one value: the lines it needs first, and its expression. */
interface Held {
  before: string;
  value: string;
}

const wrapped = fc.constantFrom(
  "X",
  "X",
  "X",
  "(X)",
  "(X« as any»)",
  "(X« satisfies any»)",
  "X«!»",
);
const member = fc.constantFrom("X.K", "X.K", "X?.K", 'X["K"]', "X[`K`]", "X?.['K']");
const either = fc.constantFrom("(yes ? A : B)", "(no ? A : B)", "(A ?? B)", "(A || B)");
const globalObject = fc.constantFrom(...GLOBAL_OBJECTS);

/** Puts code in a template's capital letters. */
const fill = (template: string, parts: Record<string, string>) =>
  template.replaceAll(/\b[A-Z]\b/g, (letter) => parts[letter] ?? letter);

let consts = 0;

// The ways the rule follows to the global object, or to its navigator.
function holders({ choices }: { choices: boolean }) {
  return fc.letrec<{ root: Held; navigator: Held }>((tie) => {
    const bare = (name: fc.Arbitrary<string>) =>
      fc.tuple(name, wrapped).map(([X, form]) => ({ before: "", value: fill(form, { X }) }));
    const from = (name: "root" | "navigator", keys: fc.Arbitrary<string>) => [
      fc.tuple(tie("root"), member, keys, wrapped).map(([{ before, value }, form, K, around]) => ({
        before,
        value: fill(around, { X: fill(form, { X: value, K }) }),
      })),
      fc
        .tuple(tie("root"), keys, fc.constantFrom("K: N", '"K": N', "[`K`]: N", "K: N = local"))
        .map(([{ before, value }, K, form]) => {
          const N = `held${++consts}`;
          return { before: `${before}const { ${fill(form, { K, N })} } = ${value}; `, value: N };
        }),
      tie(name).map(({ before, value }) => {
        const N = `held${++consts}`;
        return { before: `${before}const ${N} = ${value}; `, value: N };
      }),
      ...(choices
        ? [
            fc.tuple(tie(name), tie(name), either).map(([a, b, form]) => ({
              before: a.before + b.before,
              value: fill(form, { A: a.value, B: b.value }),
            })),
          ]
        : []),
    ];
    const size = { depthSize: "small", withCrossShrink: true } as const;
    return {
      root: fc.oneof(size, bare(globalObject), ...from("root", globalObject)),
      navigator: fc.oneof(
        size,
        bare(fc.constant("navigator")),
        ...from("navigator", fc.constant("navigator")),
      ),
    };
  });
}

const BY_NAME = ["void K;", "K(1);", "void typeof K;", "const send = K;", "local(K);", "({ K });"];
const BY_MEMBER = ["void M;", "M(1);", "M?.(1);", "const send = M;", "local(M«!»);"];
const BY_PATTERN = [
  ...["const { K } = X;", "const { K: got } = X;", 'const { "K": got } = X;'],
  ...["const { [`K`]: got = local } = X;", "let got; ({ K: got } = X);", "(({ K } = X) => K)();"],
  ...["const { self: { K } } = G;", "const { window: { global: { K: got } } = {} } = G;"],
];

/** One statement that takes one restricted name from a holder, or by its bare name. */
function uses(from: ReturnType<typeof holders>) {
  return fc.constantFrom(...NETWORK).chain((name) => {
    const [K, parent] = name.split(".").reverse() as [string, string?];
    const holder = parent === undefined ? from.root : from.navigator;
    const patterns = BY_PATTERN.filter((form) => parent === undefined || !form.includes("G"));
    return fc.oneof(
      ...(parent === undefined
        ? [fc.constantFrom(...BY_NAME).map((form) => fill(form, { K }))]
        : []),
      fc
        .tuple(holder, member, wrapped, fc.constantFrom(...BY_MEMBER))
        .map(([{ before, value }, form, around, use]) => {
          const M = fill(around, { X: fill(form, { X: value, K }) });
          return before + fill(use, { M });
        }),
      fc
        .tuple(holder, fc.constantFrom(...patterns))
        .map(([{ before, value }, form]) => before + fill(form, { K, X: value, G: value })),
    );
  });
}

// A use that fails as it runs, as one of a function's own name does, ends there.
const attempt = (statement: string) => `try { ${statement} } catch {}`;

const SHADOWS = [
  ...["{ const N = local; B }", "{ let N = local; B }", "{ B const N = local; }"],
  ...["(function (N) { B })(local);", "(({ N }) => { B })({ N: local });"],
  ...["(function () { B var N = local; })();", "try { throw local; } catch (N) { B }"],
  ...["{ function N() {} B }", "{ class N {} B }"],
];
const SCOPES = ["{ B }", "(() => { B })();", "{ later(); function later() { B } }"];
// Names that only look like restricted ones, and parts of navigator anyone may read.
const ALLOWED = [
  ...["void navigator.userAgent;", "const { userAgent } = navigator;", "const own = navigator;"],
  ...["void navigator.sendBeaconLater;", "void globalThis.prefetch;", "local.fetch(1);"],
  ...["void local.window.fetch;", "({ fetch: 1 });", '"fetch";', "«type Send = typeof fetch;»"],
  "«let send: typeof globalThis.fetch | undefined;»",
];

const shadowed = [...GLOBAL_OBJECTS, "navigator", "fetch", "XMLHttpRequest", "EventSource"];
const block = fc.oneof(
  fc
    .tuple(fc.constantFrom(...SCOPES), uses(holders({ choices: true })))
    .map(([scope, use]) => fill(scope, { B: attempt(use) })),
  // The rule doesn't follow a choice between the global object and a value of the file's
  // own, so no choice goes under a declaration that could make one side local.
  fc
    .tuple(
      fc.constantFrom(...SHADOWS),
      fc.constantFrom(...shadowed),
      fc.array(uses(holders({ choices: false })), { minLength: 1, maxLength: 2 }),
    )
    .map(([scope, N, body]) => fill(scope, { N, B: body.map(attempt).join(" ") })),
  fc.constantFrom(...ALLOWED).map((line) => `{ ${line} }`),
);

describe("the network lint rule, in one file", () => {
  // Bugs: a chained or bracketed global object (LOC-118), a const that holds one (LOC-126), a
  // choice between two (LOC-135), and a name the file declares itself (LOC-118).
  it("reports each restricted name a program takes from the global object, and no other", () => {
    fc.assert(
      fc.property(fc.array(block, { minLength: 1, maxLength: 3 }), (blocks) => {
        const program = blocks.join("\n");
        expect(reported(program), typescript(program)).toEqual(taken(program));
      }),
      {
        ...runs(300),
        examples: [
          [["{ global.fetch(1); window.window.fetch(1); }"]],
          [["{ globalThis.self['fetch'](1); const { self: { fetch } } = globalThis; }"]],
          [["(function (window) { window.fetch(1); })(local);", "{ window.fetch(1); }"]],
          [["{ new XMLHttpRequest(); void EventSource; navigator.sendBeacon(1); }"]],
          [["{ const { sendBeacon } = navigator; }", "{ navigator.userAgent; }"]],
          [["{ const g = globalThis; const h = g; const later = () => h.fetch(1); later(); }"]],
          [["{ const root = no ? global : window; root.fetch(1); (self || window).fetch(1); }"]],
        ],
      },
    );
  });

  // The rule stops where one file can't show which value a name holds. Each pair differs only
  // in that, so the second also shows that the first is close to a call it reports.
  it("follows no let, no default value, no && and no choice with another value in it", () => {
    const LIMITS = [
      ["let held = V; void held.K;", "const held = V; void held.K;"],
      ["var held = V; const { K: got } = held;", "const held = V; const { K: got } = held;"],
      ["(function (held = V) { void held.K; })();", "(function ({ K: got } = V) {})();"],
      ["void (V && W).K;", "void (V || W).K;"],
      ["void (V ? O : local).K;", "void (yes ? V : W).K;"],
      ["void (yes ? V : O).K;", "void (yes ? V : W).K;"],
      ["void (O ?? V).K;", "void (W ?? V).K;"],
      ["const { K: got } = V || O;", "const { K: got } = V || W;"],
      ["const held = (V ?? (O || W)); held.K(1);", "const held = (V ?? (V || W)); held.K(1);"],
      ["const held = no ? O : V; const kept = held; kept.K(1);", "const kept = V; kept.K(1);"],
    ];
    const others = fc.constantFrom("local", "null", '"window"', "{}", "yes", "[]");
    const { root, navigator } = holders({ choices: true });
    fc.assert(
      fc.property(
        fc.constantFrom(...NETWORK).chain((name) => {
          const holder = name.includes(".") ? navigator : root;
          return fc.record({ name: fc.constant(name), V: holder, W: holder });
        }),
        fc.constantFrom(...LIMITS),
        fc.oneof(others, fc.constantFrom("navigator.userAgent", "globalThis.document")),
        ({ name, V, W }, [unknown, known], O) => {
          const parts = { V: V.value, W: W.value, O, K: name.split(".").at(-1)! };
          const program = (form: string) => `${V.before}${W.before}${fill(form, parts)}`;
          expect(reported(program(unknown!)), typescript(program(unknown!))).toEqual([]);
          expect(reported(program(known!)), typescript(program(known!))).toEqual([name]);
        },
      ),
      runs(150),
    );
  });

  it("ends, and is right, for consts that name each other in any order", () => {
    // What each const is: the global object itself, or a choice of other consts and it.
    const consts = fc.integer({ min: 1, max: 6 }).chain((count) => {
      const side = fc.oneof(globalObject, fc.nat(count - 1), fc.constant("local"));
      return fc.array(fc.array(side, { minLength: 1, maxLength: 3 }), {
        minLength: count,
        maxLength: count,
      });
    });
    fc.assert(
      fc.property(consts, (sides) => {
        // A const holds the global object once every side of its choice does.
        const holds = new Set<number>();
        for (let size = -1; size < holds.size;) {
          size = holds.size;
          for (const [n, from] of sides.entries()) {
            const every = from.every((side) =>
              typeof side === "number" ? holds.has(side) : side !== "local",
            );
            if (every) holds.add(n);
          }
        }
        const lines = sides.map((from, n) => {
          const choice = from.map((side) => (typeof side === "number" ? `c${side}` : side));
          return `const c${n} = ${choice.join(" || ")};`;
        });
        const calls = sides.map((_, n) => `() => c${n}.fetch(${n});`);
        const program = [...calls, ...lines].join("\n");
        expect(reported(program), program).toEqual([...holds].map(() => "fetch"));
      }),
      { ...runs(150), examples: [[[[1], [0]]], [[["self"], [0], [1, "window"], [3, 0]]]] },
    );
  });
});

describe("the network lint rule, by file", () => {
  const EXEMPT = [
    "apps/api/src/lib/http-client/index.ts",
    "apps/api/src/lib/photon.ts",
    "apps/api/src/tools/send-stock-alerts.ts",
  ];
  const CALLS = [
    ...['fetch("a");', 'globalThis.fetch("a");', '"use client";\nwindow.fetch("a");'],
    ...['"use server";\nconst g = self;\ng.fetch("a");', "new XMLHttpRequest();"],
    'const { sendBeacon } = navigator;\nsendBeacon("a");',
  ];
  const OWN_FETCH = 'import { fetch } from "./own";\nfetch("a");';

  let scratch: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), "lcb-network-lint-"));
    for (const file of ["oxlint.config.ts", "package.json"])
      copyFileSync(join(ROOT, file), join(scratch, file));
    cpSync(join(ROOT, "tools/lint"), join(scratch, "tools/lint"), { recursive: true });
    mkdirSync(join(scratch, "apps"));
    for (const folder of ["node_modules", "apps/web"])
      symlinkSync(join(ROOT, folder), join(scratch, folder));
  });

  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  function filesReported(files: Map<string, string>): string[] {
    rmSync(join(scratch, "apps/api"), { recursive: true, force: true });
    for (const [path, code] of files) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), `${code}\n`);
    }
    const run = spawnSync(
      join(ROOT, "node_modules/.bin/oxlint"),
      ["--format", "json", "apps/api/src", "tools"],
      { cwd: scratch, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    for (const path of files.keys()) rmSync(join(scratch, path));
    const { diagnostics } = JSON.parse(run.stdout) as {
      diagnostics: { code: string; filename: string }[];
    };
    const found = diagnostics.filter(({ code }) => code === "local(restricted-globals)");
    return [...new Set(found.map(({ filename }) => filename))].sort();
  }

  // Bugs: pages, layouts, route handlers and tools (LOC-64), then server actions, components
  // and whatever a page imports (LOC-98), weren't checked.
  it("covers every file of the API and the tools, whatever its folder or name", () => {
    const real = readdirSync(join(ROOT, "apps/api/src"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(entry.parentPath, entry.name).slice(ROOT.length + 1));
    const invented = fc.constantFrom("components", "x", "[id]", "(shop)", "_lib", "deep", "http");
    const folder = fc
      .tuple(
        fc.constantFrom("apps/api/src", "apps/api/src/app", "apps/api/src/tools", "tools", ...real),
        fc.array(invented, { maxLength: 2 }),
      )
      .map(([start, more]) => [start, ...more].join("/"));
    const name = fc.constantFrom(
      ...["page", "layout", "route", "actions", "helper", "index", "photon", "send-stock-alerts"],
      ...["client", "not-found", "middleware", "a.test", "x-endpoint"],
    );
    const type = fc.constantFrom("ts", "tsx", "mts", "mjs", "js", "jsx", "cts");
    const file = fc.tuple(
      fc.tuple(folder, name, type).map(([start, base, ending]) => `${start}/${base}.${ending}`),
      fc.oneof(
        { weight: 5, arbitrary: fc.constantFrom(...CALLS) },
        { weight: 1, arbitrary: fc.constant(OWN_FETCH) },
      ),
    );
    fc.assert(
      fc.property(fc.array(file, { minLength: 60, maxLength: 80 }), (made) => {
        const files = new Map([
          ...made,
          ...EXEMPT.map((path) => [path, CALLS[0]!] as const),
          ["apps/api/src/app/api/new/route.ts", CALLS[0]!],
          ["apps/api/src/app/actions.ts", CALLS[1]!],
          ["apps/api/src/app/helper.ts", CALLS[0]!],
          ["apps/api/src/tools/new.ts", CALLS[0]!],
          ["tools/new.mjs", CALLS[0]!],
        ]);
        const expected = [...files].flatMap(([path, code]) =>
          code === OWN_FETCH || EXEMPT.includes(path) ? [] : [path],
        );
        expect(filesReported(files)).toEqual(expected.sort());
      }),
      // Each run lints a whole folder. Shrinking would lint hundreds, and a failure already
      // names the files.
      { ...runs(1), endOnFailure: true },
    );
  });
});

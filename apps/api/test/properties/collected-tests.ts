import { readFileSync } from "node:fs";
import * as vitest from "vitest";
import { vi } from "vitest";

// Loads a harness module or a whole test file a second time, with some of its imports
// replaced, so a property can run the real one on many made-up machines.

type Body = (...args: unknown[]) => unknown;
type Hook = "beforeAll" | "afterAll" | "beforeEach" | "afterEach";

interface Block {
  name: string;
  skipped: boolean;
  outer?: Block;
  hooks: Record<Hook, Body[]>;
  opened?: Promise<void>;
}

export interface CollectedTest {
  /** Its describes and its own name, joined by " > ". A case of it.each ends in its number. */
  name: string;
  skipped: boolean;
  /** Its own time limit, or undefined for the default. */
  limitMs: number | undefined;
  /** What it runs, as written. */
  source: string;
  before(): Promise<void>;
  body(): Promise<void>;
  after(): Promise<void>;
  /** The three in order, after its describes' beforeAll. Throws what failed. */
  run(): Promise<void>;
  /** Its name alone, as a counterexample shows it. */
  toString(): string;
}

let copies = 0;

// The files are in the folder above, so their "./db" is "../db" from here.
const fromHere = (id: string) => id.replace(/^\.\.?\//, (up) => (up === "./" ? "../" : "../../"));

/** Loads `path`, named as from this folder, with some of its imports, named as in it, replaced. */
export async function loadCopy<Module>(
  path: string,
  replaced: Record<string, object> = {},
): Promise<Module> {
  // Loads what it imports for real first. Otherwise a module loaded for the first time here
  // would keep a stand-in for every later file in this worker (LCB-299).
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  for (const [, id] of source.matchAll(/^(?:import|\}).* from "([^"]+)";$/gm)) {
    // An import of types alone can name a package that has nothing to load.
    await import(/* @vite-ignore */ fromHere(id!)).catch(() => {});
  }
  for (const [id, exports] of Object.entries(replaced)) vi.doMock(fromHere(id), () => exports);
  try {
    return (await import(/* @vite-ignore */ `${path}?copy=${++copies}`)) as Module;
  } finally {
    for (const id of Object.keys(replaced)) vi.doUnmock(fromHere(id));
  }
}

/** Collects the tests of a test file, without running them. Call `close` when done. */
export async function collectTests(path: string, replaced: Record<string, object> = {}) {
  const tests: CollectedTest[] = [];
  const opened: Block[] = [];
  let finished: Body[] = [];
  let block = newBlock("", false);

  const describe = variants((name, rest, args, skipped) => {
    const outer = block;
    block = newBlock(
      outer.name ? `${outer.name} > ${name}` : name,
      skipped || outer.skipped,
      outer,
    );
    bodyIn(rest)?.(...args);
    block = outer;
  });

  const it = variants((name, rest, args, skipped) => {
    const at = block;
    const body = bodyIn(rest);
    const chain = [...outward(at)];
    const before = async () => {
      for (const one of chain.toReversed()) await openBlock(one, opened);
      for (const one of chain.toReversed()) for (const hook of one.hooks.beforeEach) await hook();
    };
    const after = async () => {
      const last = finished;
      finished = [];
      for (const hook of last.toReversed()) await hook();
      for (const one of chain) for (const hook of one.hooks.afterEach.toReversed()) await hook();
    };
    const context = {
      skip: () => {},
      onTestFinished: (hook: Body) => void finished.push(hook),
    };
    const run = async () => {
      await before();
      try {
        await body?.(...args, context);
      } finally {
        await after();
      }
    };
    const fullName = at.name ? `${at.name} > ${name}` : name;
    tests.push({
      name: fullName,
      toString: () => fullName,
      skipped: skipped || at.skipped || !body,
      limitMs: limitIn(rest),
      source: String(body),
      before,
      body: async () => void (await body?.(...args, context)),
      after,
      run,
    });
  });

  const hook = (kind: Hook) => (body: Body) => void block.hooks[kind].push(body);
  await loadCopy(path, {
    vitest: {
      ...vitest,
      describe,
      it,
      test: it,
      beforeAll: hook("beforeAll"),
      afterAll: hook("afterAll"),
      beforeEach: hook("beforeEach"),
      afterEach: hook("afterEach"),
      onTestFinished: (body: Body) => void finished.push(body),
    },
    ...replaced,
  });

  return {
    tests,
    /** The one test whose name ends in `ending`. */
    named(ending: string): CollectedTest {
      const found = tests.filter(({ name }) => name.endsWith(ending));
      if (found.length !== 1) throw new Error(`${found.length} tests of ${path} end in ${ending}`);
      return found[0]!;
    },
    async close() {
      for (const one of opened.toReversed()) {
        for (const body of one.hooks.afterAll.toReversed()) await body();
      }
    },
  };
}

function newBlock(name: string, skipped: boolean, outer?: Block): Block {
  return {
    name,
    skipped,
    outer,
    hooks: { beforeAll: [], afterAll: [], beforeEach: [], afterEach: [] },
  };
}

function* outward(block: Block): Generator<Block> {
  for (let at: Block | undefined = block; at; at = at.outer) yield at;
}

function openBlock(block: Block, opened: Block[]): Promise<void> {
  return (block.opened ??= (async () => {
    opened.push(block);
    for (const body of block.hooks.beforeAll) {
      const undo = await body();
      if (typeof undo === "function") block.hooks.afterAll.push(undo as Body);
    }
  })());
}

const bodyIn = (rest: unknown[]) => rest.find((one): one is Body => typeof one === "function");

const limitIn = (rest: unknown[]) =>
  rest.find((one) => typeof one === "number") ??
  rest.flatMap((one) =>
    typeof one === "object" && one ? [(one as { timeout?: number }).timeout] : [],
  )[0];

// describe or it, with the variants the test files use.
function variants(
  register: (name: string, rest: unknown[], args: unknown[], skipped: boolean) => void,
) {
  const make = (skipped: boolean): object =>
    Object.assign((name: string, ...rest: unknown[]) => register(name, rest, [], skipped), {
      skipIf: (condition: unknown) => make(skipped || Boolean(condition)),
      runIf: (condition: unknown) => make(skipped || !condition),
      each:
        (cases: readonly unknown[]) =>
        (name: string, ...rest: unknown[]) => {
          for (const [i, one] of cases.entries()) {
            register(`${name} [${i}]`, rest, Array.isArray(one) ? one : [one], skipped);
          }
        },
    });
  return make(false);
}

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Where Moxfield's secret, host and calls may be named (decisions 124, 125), read from the
// source itself: it catches a name built by hand, a require or a script that lint's
// import rules can't see.

const THIS_FILE = "test/moxfield-fences.test.ts";
const TRANSPORT = "src/lib/http-client/moxfield.ts";
const CALLER = "src/lib/moxfield/deck.ts";

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((path) => path && path !== THIS_FILE && !path.startsWith("test/fixtures/"))
  .filter((path) => lstatSync(path).isFile());
const sources = files.filter(
  (path) => /^(?:src|test)\//.test(path) && /\.[cm]?[jt]sx?$/.test(path),
);
const text = new Map(files.map((path) => [path, readFileSync(path, "utf8")]));

// The files whose text matches, outside the ones allowed to.
function namedOutside(paths: string[], pattern: RegExp, allowed: string[]): string[] {
  return paths.filter((path) => !allowed.includes(path) && pattern.test(text.get(path)!));
}

// The code files that use a name as code, not in a comment or a string, outside the
// ones allowed to.
function usedOutside(name: string, allowed: string[]): string[] {
  return sources.filter((path) => {
    if (allowed.includes(path) || !text.get(path)!.includes(name)) return false;
    const source = ts.createSourceFile(path, text.get(path)!, ts.ScriptTarget.Latest);
    const uses = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, uses) === true;
    return uses(source);
  });
}

describe("Moxfield's fences", () => {
  it("read the code under src and test, src/tools and the tests' helpers included", () => {
    expect(sources).toEqual(
      expect.arrayContaining([TRANSPORT, CALLER, "src/tools/motion-frames.ts", "test/db.ts"]),
    );
  });

  it("keep the user-agent's variable in the transport, which alone reads it", () => {
    const stubbed = /vi\.stubEnv\("MOXFIELD_USER_AGENT",/g;
    const named = sources.filter((path) => {
      const source = text.get(path)!;
      const read = path.startsWith("test/") ? source.replace(stubbed, "") : source;
      return path !== TRANSPORT && /MOXFIELD_USER_AGENT/.test(read);
    });
    expect(named).toEqual([]);
  });

  it("give no browser a Moxfield variable", () => {
    expect(namedOutside(files, /NEXT_PUBLIC_MOXFIELD/i, [])).toEqual([]);
  });

  it("keep Moxfield's API host in the transport", () => {
    expect(namedOutside(sources, /api\d*\.moxfield\.com/i, [TRANSPORT])).toEqual([]);
  });

  it("keep Node's network modules in the transport", () => {
    const network = /(["'`])(?:node:)?(?:https?|http2|tls|net|undici)\1/;
    const src = sources.filter((path) => path.startsWith("src/"));
    expect(namedOutside(src, network, [TRANSPORT])).toEqual([]);
  });

  it("let only getMoxfieldDeck send a deck request, and only its test call it", () => {
    const transportTest = "test/moxfield-transport.test.ts";
    expect(usedOutside("sendDeckRequest", [TRANSPORT, CALLER, transportTest])).toEqual([]);
    expect(usedOutside("getMoxfieldDeck", [CALLER, "test/moxfield-gate.test.ts"])).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { checkBenchmark, readSuggestion } from "@/tools/suggest-bench";
import { syntheticId } from "./scryfall-fixtures";

const bolt: Suggestion = {
  name: "Lightning Bolt",
  face: "Lightning Bolt",
  cardKey: syntheticId(1),
  tier: "prefix",
};
const helix: Suggestion = {
  name: "Lightning Helix",
  face: "Lightning Helix",
  cardKey: syntheticId(2),
  tier: "prefix",
};
const names = {
  mode: "name",
  query: "lightn",
  names: [bolt, helix],
  confident: false,
} satisfies SuggestResponse;
const empty = { ...names, names: [] };
const syntax = { mode: "syntax", query: "t:goblin" } satisfies SuggestResponse;

function reply(body: unknown, cache = "public, max-age=3600", status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": cache } });
}

async function compare(direct: SuggestResponse, response: Response) {
  const outcome = await readSuggestion(direct.query, response);
  return checkBenchmark(
    [{ text: direct.query, startOf: null }],
    [
      { kind: "cold", outcomes: [outcome] },
      { kind: "direct", outcomes: [{ answer: direct }] },
    ],
    new Set([bolt.name, helix.name]),
    [],
    { line: "Postgres alone", unexpectedFallback: false },
  );
}

const ring: Suggestion = {
  name: "The One Ring",
  face: "The One Ring",
  cardKey: syntheticId(4),
  tier: "fuzzy",
};
const torbran: Suggestion = {
  name: "Torbran, Thane of Red Fell",
  face: "Torbran, Thane of Red Fell",
  cardKey: syntheticId(5),
  tier: "fuzzy",
};
const torque: Suggestion = {
  name: "Liquimetal Torque",
  face: "Liquimetal Torque",
  cardKey: syntheticId(6),
  tier: "fuzzy",
};

describe("suggestion benchmark", () => {
  it.each([
    ["accepts an acronym ahead of a name starting so", [ring, torbran, torque], []],
    ["reports no name starting so behind an acronym", [ring, torque], ["fuzzy"]],
    ["reports an acronym alone", [ring], ["fuzzy"]],
    ["reports another fuzzy name ahead of one starting so", [torque, torbran], ["fuzzy"]],
  ] as const)("%s", (_, found, tiers) => {
    const answer: SuggestResponse = { ...names, query: "tor", names: [...found] };
    const { checks, exitCode } = checkBenchmark(
      [{ text: "tor", startOf: torbran.name }],
      [{ kind: "direct", outcomes: [{ answer }] }],
      new Set(found.map(({ name }) => name)),
      [],
      { line: "Postgres alone", unexpectedFallback: false },
    );
    expect(checks.badStarts).toEqual(tiers.map((tier) => `"tor" (of ${torbran.name}): ${tier}`));
    expect(exitCode).toBe(tiers.length);
  });

  it.each([
    ["names", names],
    ["syntax", syntax],
    ["no names", empty],
  ] as const)("matches an on-time reply with %s", async (_, direct) => {
    const result = await compare(direct, reply({ ok: true, ...direct }));
    expect(result).toMatchObject({ checks: { differing: [] }, late: 0, errors: [], exitCode: 0 });
  });

  it("counts a valid timeout as late and fails even when the direct answer is empty", async () => {
    const result = await compare(empty, reply({ ok: true, ...empty }, "no-store"));
    expect(result).toMatchObject({ checks: { differing: [] }, late: 1, errors: [], exitCode: 1 });
  });

  it.each([names, syntax, { ...empty, confident: true }, { ...empty, query: "other" }])(
    "rejects a no-store reply other than the expected empty answer %j",
    async (body) => {
      await expect(
        readSuggestion(names.query, reply({ ok: true, ...body }, "no-store")),
      ).rejects.toThrow();
    },
  );

  it("rejects a refusal even with no-store", async () => {
    const refusal = { ok: false, refusal: "unavailable", message: "Try again later." };
    await expect(readSuggestion(names.query, reply(refusal, "no-store", 503))).rejects.toThrow(
      "HTTP 503",
    );
  });

  it("rejects invalid JSON", async () => {
    await expect(readSuggestion(names.query, new Response("{"))).rejects.toThrow(SyntaxError);
  });

  it.each([
    names,
    { ok: false, ...names },
    { ok: true, ...syntax, names: [] },
    { ok: true, ...names, confident: "false" },
    { ok: true, ...names, names: [{ ...bolt, cardKey: "invalid" }] },
  ])("rejects a malformed success %j", async (body) => {
    await expect(readSuggestion(names.query, reply(body))).rejects.toThrow();
  });

  it.each([
    ["order", { names: [helix, bolt] }],
    ["confidence", { confident: true }],
    ["card key", { names: [bolt, { ...helix, cardKey: syntheticId(3) }] }],
    ["face", { names: [bolt, { ...helix, face: "Other" }] }],
    ["tier", { names: [bolt, { ...helix, tier: "word" }] }],
    ["query", { query: "other" }],
  ] as const)("fails on a difference in %s", async (_, change) => {
    const result = await compare(names, reply({ ok: true, ...names, ...change }));
    expect(result.checks.differing).toEqual(['cold: "lightn"']);
    expect(result.exitCode).toBe(1);
  });
});

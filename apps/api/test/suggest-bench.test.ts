import { describe, expect, it } from "vitest";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { readSuggestion } from "@/tools/suggest-bench";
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
const syntax = { mode: "syntax", query: "t:goblin" } satisfies SuggestResponse;

function reply(body: unknown, cache = "public, max-age=3600", status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": cache } });
}

describe("suggestion benchmark", () => {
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
});

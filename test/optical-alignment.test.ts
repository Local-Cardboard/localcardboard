import { describe, expect, it } from "vitest";
import { findRule, loadPicks, readPicks, resultOf } from "../src/tools/optical-alignment";

const file = loadPicks();

describe("Ronny's optical alignment picks", () => {
  it.each(file.picks.map((pick) => [pick.id, pick] as const))(
    "pick %s finds exactly one rule, and the rule gives the pick",
    (_id, pick) => {
      const found = findRule(file, pick.features, pick.axis);
      expect(found.kind).toBe("rule");
      if (found.kind !== "rule") return;
      // Rules give whole pixels; a pick judged between two is held to its whole-pixel pick.
      expect(resultOf(found.rule, pick.given)).toBe(pick.wholePixelPick ?? pick.pick);
    },
  );
});

describe("finding a rule", () => {
  it("answers a new case from its features alone", () => {
    const found = findRule(
      file,
      { traits: ["pointed"], setting: "alone-in-circle" }, // say, an arrow right in a circle
      "x",
    );
    expect(found.kind === "rule" && resultOf(found.rule)).toBe(1);
  });

  it("works out a move that depends on the case", () => {
    const found = findRule(file, { mark: "checkbox", setting: "beside-multiline" }, "y");
    expect(found.kind === "rule" && resultOf(found.rule, { line: 24, item: 16 })).toBe(4);
  });

  it("says there is no rule for a combination no pick backs, and names the nearest", () => {
    const found = findRule(
      file,
      { mark: "download", traits: ["bottom-heavy"], setting: "after-label" },
      "y",
    );
    expect(found.kind).toBe("no rule");
    expect(found.kind === "no rule" && found.nearest.length).toBeGreaterThan(0);
  });

  it("rejects a word outside the vocabulary", () => {
    expect(() => findRule(file, { mark: "heart", setting: "alone-in-circle" }, "y")).toThrow(
      /heart/,
    );
    expect(() => findRule(file, { traits: ["round"], setting: "alone-in-circle" }, "y")).toThrow(
      /round/,
    );
  });

  it("rejects a picks file whose rule or pick uses a word outside the vocabulary", () => {
    const json = structuredClone(file);
    json.picks[0]!.features.setting = "in-a-corner";
    expect(() => readPicks(json)).toThrow(/in-a-corner/);
  });

  const twoRules = (second: object) =>
    readPicks({
      features: { mark: ["chevron"], trait: ["pointed"], setting: ["after-label"] },
      rules: [
        { id: "general", when: { setting: "after-label" }, axis: "y", move: 0 },
        { id: "second", axis: "y", move: 1, ...second },
      ],
      picks: [],
    });

  it("lets the more specific rule win", () => {
    const rules = twoRules({ when: { mark: "chevron", setting: "after-label" } });
    const found = findRule(rules, { mark: "chevron", setting: "after-label" }, "y");
    expect(found.kind === "rule" && found.rule.id).toBe("second");
  });

  it("calls two equally specific rules a tie instead of choosing", () => {
    const rules = twoRules({ when: { trait: "pointed" } });
    const found = findRule(
      rules,
      { mark: "chevron", traits: ["pointed"], setting: "after-label" },
      "y",
    );
    expect(found.kind).toBe("tie");
  });
});

import { it, expect } from "vitest";
import { z } from "zod";
import terms from "../data/source-terms.json";

it("records the date and outcome of each source review, or a pending date", () => {
  const review = z.object({
    source: z.string().trim().min(1),
    terms: z.array(z.url({ protocol: /^https$/ })).min(1),
    approval: z
      .object({
        approver: z.string().trim().min(1),
        date: z.iso.date(),
      })
      .optional(),
    lastRead: z.iso.date().nullable(),
    whatChanged: z.string().trim().min(1),
  });
  const sources = z.array(review).min(1).parse(terms.sources);
  const names = sources.map((item) => item.source);
  expect(new Set(names).size).toBe(sources.length);
  expect(names).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^US Census Bureau/),
      "GeoNames",
      "Scryfall",
      "TCGplayer, through MTGJSON",
      "Wizards of the Coast Fan Content Policy",
    ]),
  );
  for (const name of ["MTGJSON", "Moxfield"]) {
    const record = sources.find((item) => item.source === name);
    expect(record?.approval).toBeDefined();
    if (record?.lastRead) expect(record.approval!.date <= record.lastRead).toBe(true);
    expect(record?.approval?.approver).not.toContain("@");
  }
});

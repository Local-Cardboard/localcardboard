import { it } from "vitest";
import { z } from "zod";
import terms from "../data/source-terms.json";

it("records the date and outcome of each source review, or a pending date", () => {
  const review = z.object({
    lastRead: z.iso.date().nullable(),
    whatChanged: z.string().trim().min(1),
  });
  z.array(review).min(1).parse(terms.sources);
});

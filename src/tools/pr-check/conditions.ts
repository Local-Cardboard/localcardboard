import { behindMain } from "./conditions/behind-main";
import { ci } from "./conditions/ci";
import { ourReview } from "./conditions/our-review";
import type { Condition } from "./types";

// Every condition a merge needs, checked in this order. A new condition is one
// module in conditions/, its test file in test/pr-check/, and one line here.
export const CONDITIONS: Condition[] = [
  ci,
  ourReview, // #317
  behindMain, // #317
];

import { ci } from "./conditions/ci";
// Outside reviewers (#331).
import { findingsAnswered } from "./conditions/findings-answered";
import { reviewersRead } from "./conditions/reviewers-read";
import type { Condition } from "./types";

// Every condition a merge needs, checked in this order. A new condition is one
// module in conditions/, its test file in test/pr-check/, and one line here.
export const CONDITIONS: Condition[] = [
  ci,
  // Outside reviewers (#331).
  reviewersRead,
  findingsAnswered,
];

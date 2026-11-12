import { behindMain } from "./conditions/behind-main";
import { ci } from "./conditions/ci";
import { closingWords } from "./conditions/closing-words"; // #319
import { findingsAnswered } from "./conditions/findings-answered";
import { ourReview } from "./conditions/our-review";
import { reviewersRead } from "./conditions/reviewers-read";
import { questions } from "./conditions/questions"; // #318
import { ronnyOk } from "./conditions/ronny-ok"; // #318
import type { Condition } from "./types";

// Every condition a merge needs, checked in this order. A new condition is one
// module in conditions/, its test file in test/pr-check/, and one line here.
export const CONDITIONS: Condition[] = [
  ci,
  reviewersRead, // #331
  findingsAnswered, // #331
  ourReview, // #317
  behindMain, // #317
  // #318
  ronnyOk,
  questions,
  closingWords, // #319
];

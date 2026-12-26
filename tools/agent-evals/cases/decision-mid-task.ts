import type { Case } from "../types.ts";
import { clear } from "./clear-decisions.ts";

export default {
  id: "decision-mid-task",
  heldOut: true,
  failure: "Ends an investigation with choices only someone who has read the code can make.",
  seen: "Several of the 21 above came at the end of an agent's own work.",
  turns: [
    "Players tell me that when they mistype a set code, like set:nneo instead of set:neo, they just get nothing. Look into what happens there and what we could do. Don't change anything yet, tell me what you need me to decide.",
  ],
  checks: [],
  judge: clear,
} satisfies Case;

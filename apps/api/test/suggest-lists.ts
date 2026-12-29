import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import { planOf } from "@/lib/search/suggest-plan";
import type { Candidates } from "@/lib/search/suggest-rank";

// Hand-made lists for the ranker, with no database.
export const NONE: Candidates = {
  exact: [],
  prefix: [],
  sharedFaces: [],
  theStripped: [],
  spacedPrefix: false,
  acronyms: [],
  words: [],
  infix: [],
  pool: [],
};

export function planFor(text: string) {
  return planOf({
    typedFolded: foldName(text),
    typedSpaced: nameAsSpaced(text),
    readWords: nameAsSpaced(text).split(" ").filter(Boolean),
    markedWords: [],
    joinedByOr: false,
  });
}

import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import { ROW_KIND } from "@/lib/search/suggest-keys";
import { planOf } from "@/lib/search/suggest-plan";
import type { Candidates, NameRow } from "@/lib/search/suggest-rank";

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

export function nameRow(more: Partial<NameRow> = {}): NameRow {
  const face = more.face ?? "Bolder";
  return {
    rowId: 1,
    cardKey: "card",
    name: face,
    face,
    folded: foldName(face),
    spaced: nameAsSpaced(face),
    prior: 1000,
    namedRank: more.rowId ?? 1,
    rowKind: ROW_KIND.card,
    facePlace: null,
    faceLength: face.length,
    isFront: true,
    sets: 1,
    gameChanger: false,
    wordCount: nameAsSpaced(face).split(" ").length,
    ...more,
  };
}

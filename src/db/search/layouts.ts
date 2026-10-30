import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { DOUBLE_FACED_TOKEN, layoutIn, token } from "./layout-lookup";
import type { WordGroup } from "./word-group";

// The layout words (#85), as Scryfall matches them (research note §2, "Layouts"): each
// matches the printings whose layout is one of its own. Scryfall also reads a reversible
// card's faces' layouts (is:reversible is:adventure finds its 3 Omen reversibles); we
// read the printing's layout only. And the face words (#86, research note §2, "Faces
// and meld pieces").

// Two faces of its own, each with its own picture: not meld, flip, split, adventure or
// prepare cards, whose faces share one side.
const doubleFaced = layoutIs(
  "transform",
  "modal_dfc",
  "reversible_card",
  "art_series",
  DOUBLE_FACED_TOKEN,
);

export const layoutWords: WordGroup = {
  isWords: {
    split: layoutIs("split"),
    flip: layoutIs("flip"),
    transform: layoutIs("transform"),
    // Both meld parts and the result.
    meld: layoutIs("meld"),
    leveler: layoutIs("leveler"),
    adventure: layoutIs("adventure"),
    class: layoutIs("class"),
    prepare: layoutIs("prepare"),
    // The Un-set augments and the hosts they join.
    augmentation: layoutIs("augment", "host"),
    reversible: layoutIs("reversible_card"),
    // Its layout or its type line (layout-lookup.ts).
    token: () => token,
    artseries: layoutIs("art_series"),
    // Planes and phenomena.
    planar: layoutIs("planar"),
    // The face words (#86).
    mdfc: layoutIs("modal_dfc"),
    dfc: doubleFaced,
    doublesided: doubleFaced,
    // Its own entry in its related cards, found by name (the meld role lookup column).
    meldpart: meldRoleIs("meld_part"),
    meldresult: meldRoleIs("meld_result"),
  },
};

function meldRoleIs(role: "meld_part" | "meld_result"): () => SQL {
  return () => sql`${cardPrinting.meldRole} = ${role}`;
}

function layoutIs(...layouts: string[]): () => SQL {
  const condition = layoutIn(layouts);
  return () => condition;
}

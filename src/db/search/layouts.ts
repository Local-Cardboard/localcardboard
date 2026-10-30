import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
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
  "double_faced_token",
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
    token: tokenCondition,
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
  const layoutList = inList(layouts);
  return () => sql`${cardPrinting.layout} IN (${layoutList})`;
}

// A token or double-faced token layout (an emblem's own layout isn't one, though The
// Ring // The Ring Tempts You is), or a type line holding Token whatever the layout, as
// t:token matches it: Scryfall's is:token finds the flip Roles, the reversible Mechtitan
// and the normal Spirit Sorcerer Token, and t:token -is:token nothing (Oct 30, 2026).
// Exported for the extras hidden by default (extras.ts), which are these tokens too.
export function tokenCondition(): SQL {
  const layoutList = inList(["token", "double_faced_token"]);
  return sql`(${cardPrinting.layout} IN (${layoutList}) OR ${cardPrinting.typeLine} ILIKE '%token%')`;
}

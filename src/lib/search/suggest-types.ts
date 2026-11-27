// What card-name autocomplete answers for a typed text. The server's suggest builds it
// and its endpoint sends it, so the browser reads this same shape. It covers plain
// name searches only: a text holding any search syntax gets { mode: "syntax" } and
// no names. Each answer echoes its text in `query`, so a search bar can drop an answer
// that comes back after one for a later text (LOC-120).
export type SuggestResponse =
  | {
      mode: "syntax";
      // The text read as search syntax.
      query: string;
    }
  | {
      mode: "name";
      // The text the names were found for.
      query: string;
      // Best first, one a card.
      names: Suggestion[];
      // The first name is the card the player means, so Enter can go to it.
      confident: boolean;
    };

export type Suggestion = {
  // The card's whole name, as search shows it: Delver of Secrets // Insectile Aberration.
  name: string;
  // The face whose name matched (Insectile Aberration), or the whole name.
  face: string;
  // The card's key (cardKey in src/db/shown-printings.ts).
  cardKey: string;
  // How the text matched: the whole name or a face's, the start of the name, the start
  // of a word for each typed word in order, the middle of the name, or a typo.
  tier: "exact" | "prefix" | "word" | "infix" | "fuzzy";
};

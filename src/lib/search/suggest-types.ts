export type SuggestResponse =
  | {
      mode: "syntax";
      query: string;
    }
  | {
      mode: "name";
      query: string;
      names: Suggestion[];
      confident: boolean;
    };

export type Suggestion = {
  name: string;
  face: string;
  cardKey: string;
  tier: "exact" | "prefix" | "word" | "infix" | "fuzzy";
};

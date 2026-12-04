import { funnyCard } from "./joke-printings";
import { setTypeIs } from "./set-lookup";
import type { WordGroup } from "./word-group";

export const setKindWords: WordGroup = {
  isWords: {
    alchemy: () => setTypeIs("alchemy"),
    masterpiece: () => setTypeIs("masterpiece"),
    memorabilia: () => setTypeIs("memorabilia"),
    funny: () => funnyCard,
  },
};

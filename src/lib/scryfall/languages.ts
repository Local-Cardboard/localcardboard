// Scryfall's card language codes (https://scryfall.com/docs/api/languages, Oct 29, 2026).
export const scryfallLanguages = [
  "en",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "ja",
  "ko",
  "ru",
  "zhs",
  "zht",
  "he",
  "la",
  "grc",
  "ar",
  "sa",
  "ph",
  "qya",
  "dw",
  "tlh",
] as const;

export type ScryfallLanguage = (typeof scryfallLanguages)[number];

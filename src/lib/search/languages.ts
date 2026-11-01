import { scryfallLanguages, type ScryfallLanguage } from "@/lib/scryfall/languages";
import type { Read } from "./read";

// The spellings lang: takes for each of Scryfall's language codes, as Scryfall's own
// lang: takes them (measured Nov 1, 2026; research note §2, "Languages"): the code,
// the code printed on cards where it differs, the name, a three-letter code and
// some locales. Scryfall turns away any other, `fra`, `chinese`, `kl` and `ko_kr`
// among them, with "Unknown language".
const LANGUAGE_SPELLINGS: Record<ScryfallLanguage, string[]> = {
  en: ["english", "eng", "enus"],
  es: ["sp", "spanish", "spa", "eses"],
  fr: ["french", "fre", "frfr"],
  de: ["german", "deu", "ger", "dede"],
  it: ["italian", "ita", "itit"],
  pt: ["portuguese", "por", "ptbr", "br"],
  ja: ["jp", "japanese", "jpn", "jap", "jajp"],
  ko: ["kr", "korean", "kor"],
  ru: ["russian", "rus", "ruru"],
  zhs: ["cs", "simplifiedchinese", "zh", "zhcn", "cn"],
  zht: ["ct", "traditionalchinese", "chi", "zhtw", "tw"],
  he: ["hebrew", "heb"],
  la: ["latin"],
  grc: ["ag", "ancientgreek", "greek"],
  ar: ["arabic", "ara"],
  sa: ["sanskrit", "san"],
  ph: ["phyrexian", "phy"],
  qya: ["quenya"],
  dw: ["dwarvish"],
  tlh: ["klingon"],
};

// Every language: lang:any, or lang:all, as on Scryfall.
export const ANY_LANGUAGE = "any";

// What a lang: value names: one language, or every one.
type LanguageValue = ScryfallLanguage | typeof ANY_LANGUAGE;

const languageOf = new Map<string, LanguageValue>([
  [ANY_LANGUAGE, ANY_LANGUAGE],
  ["all", ANY_LANGUAGE],
  ...scryfallLanguages.flatMap((code) =>
    [code, ...LANGUAGE_SPELLINGS[code]].map((spelling): [string, ScryfallLanguage] => [
      spelling,
      code,
    ]),
  ),
]);

// The language code a lang: value names, or `any`. Scryfall ignores capitals, spaces,
// underscores and hyphens in it: `"Simplified Chinese"`, `ja_jp` and `ja-jp` are read.
export function readLanguage(value: string): Read<LanguageValue> {
  const language = languageOf.get(value.toLowerCase().replace(/[\s_-]/g, ""));
  return language === undefined
    ? { ok: false, problem: `unknown language "${value}"` }
    : { ok: true, value: language };
}

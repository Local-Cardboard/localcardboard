// Every search word in Scryfall's search syntax, with its aliases (research note
// docs/research/scryfall-search.md, §1 and §4), plus our own (decisions 68 and 73),
// and how search treats each today. A word our data can't answer is ignored with
// its reason, and the rest of the search runs (decision 56). Every other word is
// built, and marked `built`; docs/agents/search-words.md has the steps and the pieces
// to reuse.
import { codeAt } from "./string-methods";
import { readColours, readProducedMana, withoutMarks } from "./colours";
import { readDate } from "./dates";
import { readLanguage } from "./languages";
import { readDevotion, readManaCost } from "./mana";
import { problemOf, type Read } from "./read";
import {
  isOutOfRange,
  isStat,
  leadingNumber,
  leadingSide,
  MANA_VALUE_ALIASES,
  PLUS_SIGNED,
  readManaValue,
  readNumberValue,
  readStatValue,
  STAT_WORDS,
} from "./stats";
import type { Comparison, Term } from "./reader";

// What a search word is: a test of the printing or of a copy a shop has, or a display
// option, which changes how results are shown. A copy word (the fitting copy rule, decisions 65 and 68)
// is known by its word group's copy conditions (src/db/search/word-group.ts).
type WordKind = "printing" | "display-option";

// "invalid" is a pattern PostgreSQL can't read, which only search can find out.
// "replaced" is a display option a later one of the same word replaces (prefer:).
export type Treatment =
  | { kind: "searched" }
  | { kind: "no-data" | "unknown" | "invalid" | "replaced"; reason: string };

export interface ValueSpec {
  aliases?: string[];
  kind?: WordKind;
  // Why our data can't answer it.
  noData?: string;
  built?: boolean;
}

interface WordSpec extends ValueSpec {
  // The values it takes, when they come from a list. Any other value is unknown,
  // unless the word also takes values from outside the list.
  values?: Record<string, ValueSpec>;
  otherValues?: boolean;
  comparisons?: Comparison[];
  // Whether it takes a pattern between slashes. A word that doesn't, built or not,
  // ignores one, as Scryfall does: "Unknown regular expression keyword “cn”", and
  // “is” for is:, not: and has: (Oct 30, 2026).
  patterns?: boolean;
  // false for a word that ignores a quoted value, as Scryfall's is:, has: and not: do:
  // is:"foil" is ignored with "Unknown keyword “is”" (Nov 23, 2026). So do unique:,
  // order:, direction: and include:, which keep the quote marks in the value, and none of
  // their values holds one: t:pest unique:"prints" gives t:pest's 8 cards, with "Unknown
  // unique mode “"prints"” was ignored", not unique:prints' 14 (Nov 24, 2026, #597).
  takesQuotes?: false;
  // Whether its value is plain text even where it starts with a slash, as Scryfall reads
  // the colour words': t:dragon c:/b/u is c:bu, and c:/b r/ is c:/b and r/ (Nov 23, 2026).
  plainValue?: boolean;
  // Whether it compares numbers, or a stat (usd>tou). Scryfall's reader cuts a number
  // word's plain value off where its number or the stat's name ends (leadingValue,
  // below). Its number words take no plus sign: with : or = they ignore `pow=+1`
  // ("Unknown keyword “pow”"), and with any other comparison `pow>=+0` finds nothing,
  // with no warning (Oct 30, 2026; research note §2).
  comparesNumbers?: boolean;
  // Which of a number word's values it reads as text with a comparison, in quotes or
  // with a plus sign too, where Scryfall takes any other such value as no number
  // (readsNoNumber).
  readsAsText?: (value: string, comparison: Comparison) => boolean;
  // Whether a comparison it doesn't take makes the term a name word of its whole text
  // (asNameWord), a plain or quoted value and all, as Scryfall reads it: t:creature
  // date<2026-11-01 t>goblin gives the 6 cards of tgoblin, t>"" the 12,053 of t and
  // name>"" 21, and t>="" nothing, as no name holds t= (Nov 27, 2026; LOC-138). With no
  // value, t> is the name word t, and t>/goblin/ the name word t, then /goblin/, as the
  // reader reads them (keyedSlow; LOC-167).
  readsOtherComparisonsAsName?: true;
  // Whether a display option's values are switches that each count, wherever they sit,
  // with a minus sign or without (include:), rather than the last term counting.
  switches?: boolean;
  valueProblem?: (value: string, comparison: Comparison) => string | undefined;
  // Whether Scryfall drops each `_` and `-` typed anywhere in the word's name
  // (`flavor_text:` and `flavor-text:` are `ft:`). Any other word keeps them: `po_w=1`
  // is an unknown word (research note §2, "Underscores, hyphens and short spellings").
  // It reads two hyphens together as an em dash first, which no word's name holds (the
  // reader's level), and a non-breaking hyphen the reader keeps as a hyphen after
  // (`flavor‑‑text:` is `ft:`; LOC-27).
  dropsFromName?: true;
  // The marks Scryfall drops wherever they are typed in the word's value, in quotes too
  // (`is:surge_foil` is `is:surgefoil`, `s:d.tk` is `s:dtk`, `frame:"show case"` is
  // `frame:showcase`). Any other word's value keeps them: `r:my_thic` is an unknown
  // rarity (research note §2, "Marks in a value").
  dropsFromValue?: RegExp;
}

// A `_`, or a `-` with no `-` beside it: Scryfall reads two together as an em dash,
// which ends an is: value (the reader's cutIsValueEnd) but stays in one that starts
// with it: it ignores is:--surgefoil (“is:—surgefoil”; Nov 24, 2026). A non-breaking
// hyphen the reader keeps beside a hyphen is a hyphen that pairs with none:
// is:surge‑‑foil and is:‑‑surgefoil are is:surgefoil (Nov 27, 2026; LOC-27).
const UNDERSCORES_AND_LONE_HYPHENS = /_|\u2011|(?<!-)-(?!-)/g;
// What layout:, st:, s: and in: drop, and prefer: but the spaces: `_`, `-`, `.`, an en
// or em dash, the quote marks and the space (t:dragon layout:trans.form,
// layout:trans–form and layout:"trans form" give layout:transform's 8 cards; Nov 24,
// 2026), and a non-breaking hyphen the reader keeps beside a hyphen, which is one
// (layout:trans‑‑form and s:d‑‑tk give layout:transform's 8 and s:dtk's 26; Nov 27,
// 2026; LOC-27). Every other mark stays: layout:trans,form finds nothing, and
// st:duel·deck is ignored ("Unknown set type"). The spaces are every one the reader
// reads as a space (its SPACE): a tab, a no-break space, U+200B and the rest give
// s:dtk's 26 in s:"d<space>tk", as a space does, but U+0085, which the reader keeps in a
// word (Not followed, #633), stays (Nov 27, 2026; LOC-150).
const DOTS_DASHES_QUOTE_MARKS_AND_SPACES = /[\s\u200b_\-\u2011.–—'"‘’“”]/g;
const DOTS_DASHES_AND_QUOTE_MARKS = /[_\-\u2011.–—'"‘’“”]/g;
// What frame: drops: the spaces (as above), every ASCII mark but # + = ^ and ~, an en
// or em dash and the curly quote marks (t:dragon frame:show!case, frame:show,case and
// frame:"show(case" give frame:showcase's 73 cards, and frame:show+case and
// frame:show·case are ignored, "Unknown frame"; Nov 24, 2026), and a non-breaking
// hyphen beside a hyphen, which is one (frame:show‑‑case gives the 73; LOC-27).
const FRAME_MARKS = /[\s\u200b!"$%&'()*,\-\u2011./:;<>?@[\\\]_`{|}–—‘’“”]/g;

function withoutUnderscoresAndHyphens(text: string): string {
  const len = text.length;
  let result = "";
  let start = 0;
  for (let i = 0; i < len; i += 1) {
    const code = codeAt(text, i);
    if (code === 95 || code === 45 || code === 8209) {
      if (i > start) result += text.slice(start, i);
      start = i + 1;
    }
  }
  if (start === 0) return text;
  return start < len ? result + text.slice(start) : result;
}

function valueProblemOf(
  reader: (value: string, comparison: Comparison) => Read<unknown>,
): WordSpec["valueProblem"] {
  return (value, comparison) => problemOf(reader(value, comparison));
}

const colourProblem = valueProblemOf((value) => readColours(withoutMarks(value)));

const EQUALS: Comparison[] = [":", "="];

const statWords = Object.fromEntries(
  Object.keys(STAT_WORDS)
    .filter(isStat)
    .map((stat): [string, WordSpec] => [
      stat,
      {
        aliases: [...STAT_WORDS[stat]],
        built: true,
        comparesNumbers: true,
        valueProblem: valueProblemOf((value) => readStatValue(value, stat)),
      },
    ]),
);

// The type line and text words, with their aliases. Scryfall gives t=pest the same 8
// cards as t:pest (Oct 30, 2026), and so too o=, fo=, kw= and ft=, and reads any other
// comparison as part of a name word (readsOtherComparisonsAsName). It takes flavour:,
// flavortext: and flavourtext: as ft: (Nov 23, 2026).
const textWords = Object.fromEntries(
  Object.entries({
    t: ["type"],
    o: ["oracle"],
    fo: ["fulloracle"],
    kw: ["keyword"],
    ft: ["flavor", "flavour", "flavortext", "flavourtext"],
  }).map(([word, aliases]): [string, WordSpec] => [
    word,
    {
      aliases,
      built: true,
      comparisons: EQUALS,
      readsOtherComparisonsAsName: true,
      patterns: word !== "kw",
      dropsFromName: true,
    },
  ]),
);

const NO_FIELD = "Scryfall's card data has no field for it";
const ALL_LANGUAGES = "it needs Scryfall's card file in every language, which we don't load";
const NO_EUROS = "we load no euro prices";
const NO_TIX = "we load no Magic Online ticket prices";

// Values written as a list: "transform/tdfc meld" is `transform`, alias `tdfc`, and `meld`.
function listed(list: string, spec: ValueSpec = {}): Record<string, ValueSpec> {
  return Object.fromEntries(
    list
      .trim()
      .split(/\s+/)
      .map((entry) => {
        const [value, ...aliases] = entry.split("/");
        return [value!, aliases.length > 0 ? { ...spec, aliases } : spec];
      }),
  );
}

// Scryfall's card languages (https://scryfall.com/docs/api/languages, Oct 29, 2026):
// the code, the code printed on cards where it differs, and the name.
const languages = listed(
  `en/english es/sp/spanish fr/french de/german it/italian pt/portuguese ja/jp/japanese
   ko/kr/korean ru/russian zhs/cs/simplifiedchinese zht/ct/traditionalchinese he/hebrew
   la/latin grc/ag/ancientgreek ar/arabic sa/sanskrit ph/phyrexian qya/quenya dw/dwarvish
   tlh/kl/klingon`,
  { noData: ALL_LANGUAGES },
);

// Scryfall's set types (https://scryfall.com/docs/api/sets, Oct 30, 2026).
const setTypes = listed(
  `core expansion masters eternal alchemy masterpiece arsenal from_the_vault spellbook
   premium_deck duel_deck draft_innovation treasure_chest commander planechase archenemy
   vanguard funny starter box promo token memorabilia minigame`,
  { built: true },
);

// Scryfall's rarities, each also by its letter (r:m is r:mythic; Oct 30, 2026).
const rarities = listed("common/c uncommon/u rare/r special/s mythic/m bonus/b", { built: true });

// Scryfall ignores `edhrec:abc` and `artists:abc`, and takes a decimal (`edhrec<1.5`
// finds Sol Ring; Oct 30, 2026).
const numberProblem = valueProblemOf(readNumberValue);

// The formats in Scryfall's card data (its legalities), each with the shortcuts
// Scryfall's f:, banned: and restricted: still take (measured Oct 30, 2026; research
// note §2): f:edh is f:commander, f:1 f:vintage. Any other is unknown: "Unknown game
// format “extended”".
const formats = listed(
  `standard/s/t2/type2/2 future/f/fut historic/h timeless/t/tl/time/timel
   gladiator/gl/glad pioneer/pi/pio/pion/e/ex modern/m legacy/l/t1.5/type1.5/1.5
   pauper/p/pau vintage/v/1/t1/type1/ch penny/pd commander/edh/c oathbreaker/ob/ok/oath
   standardbrawl/sb brawl/b/br/hb/historicbrawl competitivebrawl/cb/cbr/cbrawl
   alchemy/a/al paupercommander/pdh/pedh duel/dc/d/duelc/duelcommander
   oldschool/os/9394/oldschool9394 premodern/pre/pm predh/prdh tlr`,
  { built: true },
);

// Scryfall's games: our data holds only paper printings (decision 31), so game:astral
// and game:sega, which Scryfall knows, find nothing.
const games = listed("paper arena mtgo astral sega", { built: true });

// Scryfall's security stamps, as its card data names them (research note §2): it
// ignores any other, with "Unknown security stamp “star”" (Oct 30, 2026). Only digital
// printings carry the Arena one, and we keep none (decision 31), so stamp:arena finds
// nothing.
const securityStamps = listed("oval triangle acorn circle heart arena", { built: true });

// Scryfall's frame editions, with the other names its frame: takes for them (research
// note §2): frame:classic is frame:1997, frame:modern frame:2003, frame:m15 frame:2015.
// Any other value is unknown: "Unknown frame “2020”" (Oct 30, 2026).
const frameEditions = listed("1993 1997/classic 2003/modern 2015/m15 future", {
  built: true,
});

// The frame eras Scryfall's frame: takes, and the editions each stands for: frame:old
// (or frame:retro) and frame:new (Oct 30, 2026).
const frameEras: Record<string, ValueSpec & { editions: string[] }> = {
  old: { aliases: ["retro"], built: true, editions: ["1993", "1997"] },
  new: { built: true, editions: ["2003", "2015", "future"] },
};

// The frame effects Scryfall's frame: takes: every one in its card data but fullart,
// surgefoil and translucent, each of which it ignores with "Unknown frame" and the
// value, as in "Unknown frame “fullart”"; and frame:legend for legendary,
// frame:extended for extendedart, frame:nyx and frame:nyxtouched for enchantment (Oct
// 30, 2026; surgefoil and translucent Nov 27, 2026).
const frameEffects = listed(
  `legendary/legend inverted extendedart/extended showcase enchantment/nyxtouched/nyx
   etched sunmoondfc devoid tombstone snow lesson colorshifted compasslanddfc companion
   fandfc miracle mooneldrazidfc spree convertdfc originpwdfc draft shatteredglass
   upsidedowndfc waxingandwaningmoondfc`,
  { built: true },
);

// The frame editions a frame: value means, by any name Scryfall takes for it: its own
// edition, or every edition of its era. A frame effect means none, so undefined.
export function frameEditionsOf(value: string): string[] | undefined {
  const frame = canonicalValue("frame", value) ?? value;
  if (Object.hasOwn(frameEditions, frame)) return [frame];
  return Object.hasOwn(frameEras, frame) ? frameEras[frame]!.editions : undefined;
}

// Scryfall: "You must provide a valid v4 UUID." (Oct 30, 2026).
const ORACLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Scryfall: "Invalid date “2021-13”" (Oct 30, 2026). A value not written like a date
// may be a set code, which only the database can check.
function dateProblem(value: string): string | undefined {
  return readDate(value) === "invalid" ? `"${value}" isn't a date` : undefined;
}

function oracleIdProblem(value: string): string | undefined {
  return ORACLE_ID.test(value) ? undefined : `"${value}" isn't an oracle ID`;
}

// Kinds of promo (#91, part of #43): research note §2, "Kinds of promo". And every
// other promo type in Scryfall's card data, each its own is: word (#559): research note
// §2, "layout:, usdfoil, the other promo types and lore:". With the other spellings
// Scryfall takes (#581): research note §2, "Underscores, hyphens and short spellings".
export const promoKinds = listed(
  `prerelease release buyabox/bab giftbox gameday fnm/fridaynightmagic judge_gift league
   arena_league player_rewards media_insert instore convention set_promo intro_pack
   planeswalker_deck/pwdeck starterdeck startercollection beginnerbox datestamped
   stamped/planeswalkerstamp/pwstamp playtest
   boosterfun boxtopper brawldeck bringafriend/baf bundle chocobotrackfoil/chocobotrack
   commanderparty commanderpromo concept confettifoil/confetti cosmicfoil dazzlefoil
   dossier doubleexposure doublerainbow/doublerainbowfoil draculaseries draftweekend
   dragonscalefoil/dragonscale duels embossed/embossedfoil event facetfoil ffi ffii
   ffiii ffiv ffix ffv ffvi ffvii ffviii ffx ffxi ffxii ffxiii ffxiv ffxv ffxvi
   firstplacefoil/firstplace gilded gleaminggold godzillaseries halofoil/halo headliner
   imagine invisibleink japanshowcase jpwalker magnified manafoil metal/metalfoil
   moonlitland neonink oilslick/oilslickfoil openhouse plastic playpromo portrait poster
   premiereshop promopack rainbowfoil/rainbow raisedfoil/raised ravnicacity resale
   ripplefoil/ripple schinesealtart scroll serialized setextension silverfoil
   silverscroll singularityfoil sldbonus sourcematerial standardshowdown stepandcompleat
   storechampionship textured themepack thick tourney upsidedown upsidedownback vault
   wizardsplaynetwork/wpn`,
  { built: true },
);

// Scryfall's layouts (https://scryfall.com/docs/api/layouts, Nov 23, 2026). No paper
// printing has the battle layout, so layout:battle finds nothing, as on Scryfall.
const layouts = listed(
  `normal split flip transform modal_dfc meld leveler class case saga adventure prepare
   mutate prototype battle planar scheme vanguard token double_faced_token emblem augment
   host art_series reversible_card front_card`,
  { built: true },
);

// The is:, has: and not: words (the research note's §4 tables), grouped by the
// ticket that builds them.
const isValues: Record<string, ValueSpec> = {
  // Layouts (#85): each matches the printing's layout, and is:token a Token type line
  // too.
  ...listed(
    `split flip transform/tdfc meld leveler adventure class prepare augmentation/augment
     reversible token artseries planar`,
    { built: true },
  ),
  // Faces and meld pieces (#86): two-faced layouts, and a printing's own part in a meld.
  ...listed(`mdfc/modaldfc dfc doublesided meldpart meldresult`, { built: true }),
  // Words that follow the type line (#87, part of #43): research note §2, "Spells,
  // permanents, historic, party and outlaw".
  ...listed("spell permanent historic party outlaw", { built: true }),
  // Words that read a card's stats and mana symbols (#88, part of #43): research note
  // §2, "Bears, vanilla, hybrid and Phyrexian".
  ...listed("bear vanilla hybrid/splitmana phyrexian/phyrexia", { built: true }),
  // Kinds of set (#90): the printing's set type, and is:funny Scryfall's joke cards.
  ...listed(`alchemy masterpiece memorabilia funny`, { built: true }),
  // ID numbers and pictures (#96): each matches a printing that has the field, on the
  // card or on a face.
  ...listed(
    `indicator/ci watermark multiverseid/multiverse arenaid mtgoid tcgplayer cardmarket
     illustration`,
    { built: true },
  ),
  // Ronny, Oct 31: ignored, as Scryfall's search knows about twice the resource IDs its
  // card data publishes (research note §2, "ID numbers and pictures").
  resource: {
    noData: "we can't answer it: our card data lacks about half the resource IDs Scryfall knows",
  },
  // Text and parts (#97): each matches a printing that has the field, on the card or on
  // a face; is:related every printing of a card with related cards.
  ...listed(`artist flavor flavorname localizedname printedtext related back lights stamp`, {
    built: true,
  }),
  // Lists and flags (#89, part of #43): research note §2, "Lists and flags". Scryfall
  // ignores is:online: "Checking if cards are “online” is not supported" (Oct 30, 2026).
  ...listed("gamechanger reserved booster promo spotlight/story digital", { built: true }),
  ...promoKinds,
  // Universes Beyond and the special foils (#92, part of #43): research note §2,
  // "Universes Beyond and special foils". Scryfall takes is:ub and is:notub too (Oct
  // 30, 2026), as prefer: does.
  ...listed(
    `universesbeyond/ub notuniversesbeyond/notub glossy surgefoil/surge galaxyfoil/galaxy
     fracturefoil/fracture`,
    { built: true },
  ),
  // The picture (#93): each reads the printing's flag in Scryfall's card data.
  ...listed(`full/fullart hires/highres textless oversized variation`, { built: true }),
  // Frame and border (#94): the frame edition, a frame effect, or the border colour
  // (research note §2, "Frame and border is: words"). Scryfall ignores is:inverted:
  // "Checking if cards are “inverted” is not supported" (Oct 30, 2026).
  ...listed(
    `new old modern future colorshifted tombstone showcase extended/extendedart
     futureshifted timeshifted borderless`,
    { built: true },
  ),
  // Default and atypical printings (#95, part of #43): research note §2, "Default and
  // atypical printings". is:atypical is exactly -is:default.
  ...listed(
    `default/typical/normal/traditional/baseline atypical/nondefault/abnormal/nontraditional`,
    { built: true },
  ),
  // Commander roles (#130, part of #44): rules written from card fields (decision 64;
  // research note §2, "Commander roles").
  ...listed("commander brawler/brawlcommander duelcommander oathbreaker partner", {
    built: true,
  }),
  // Land nicknames (#127, #128 and #129, part of #44): lists of card names in
  // data/land-lists.json (decision 64; research note §2, "Land nicknames").
  ...listed(
    `
    fetchland dual shockland checkland painland
    bikeland/cycleland/bicycleland bondland/crowdland/bbdland/battlebondland bounceland/karoo
    canopyland/canland/canopy creatureland/manland fastland filterland gainland
    pathway scryland surveilland shadowland/snarl slowland storageland
    tangoland/battleland tricycleland/trikeland/triome triland
  `,
    { built: true },
  ),
  // Card shapes (#131, part of #44): rules written from card fields (decision 64;
  // research note §2, "Card shapes").
  ...listed("frenchvanilla modal etb companion", { built: true }),
  // Printing nicknames (#132, part of #44): rules written from card fields (decision
  // 64; research note §2, "Printing nicknames"). is:fwb is Revised's printings in other
  // languages, which our English card file doesn't hold.
  ...listed("scryfallpreview ff fbb extra", { built: true }),
  fwb: { noData: ALL_LANGUAGES },
  // A card's printing history.
  // Reprints and first prints (#125): research note §2, "Reprints and first prints".
  ...listed("reprint unique/onlyprint firstprint paperart", { built: true }),
  englishart: { noData: ALL_LANGUAGES },
  // Finishes (#107): copy words, which test the copy a shop has (decision 65).
  ...listed("foil nonfoil etched/etch/etchedfoil", { built: true }),
  ...listed(
    `artistmisprint invitational covered worthy spellbook conjureonly oddframe translucent
     newinpauper rebalanced`,
    { noData: NO_FIELD },
  ),
  spikey: { noData: "Scryfall's card data has only today's bans and restrictions" },
  // Search leaves out every printing with a content warning, so this matches nothing
  // (decision 49).
  contentwarning: { built: true },
};

export const searchWords: Readonly<Record<string, WordSpec>> = {
  // Plain words, quoted phrases and `!` exact names are name words too. Scryfall takes
  // name= as name:, and reads name!=, name> and name< as part of a name word (Nov 23 and
  // 27, 2026).
  name: {
    built: true,
    comparisons: EQUALS,
    readsOtherComparisonsAsName: true,
    patterns: true,
    dropsFromName: true,
  },
  // Scryfall takes colour: and colours: as c:, and ci: and commander: as id: (Nov 23,
  // 2026).
  c: {
    aliases: ["color", "colors", "colour", "colours"],
    built: true,
    plainValue: true,
    valueProblem: colourProblem,
  },
  id: {
    aliases: ["identity", "ci", "commander"],
    built: true,
    plainValue: true,
    valueProblem: colourProblem,
  },
  m: { aliases: ["mana"], built: true, valueProblem: valueProblemOf(readManaCost) },
  mv: {
    aliases: [...MANA_VALUE_ALIASES],
    built: true,
    comparesNumbers: true,
    valueProblem: valueProblemOf(readManaValue),
    // Scryfall reads even and odd in quotes too: t:pest mv:"odd" finds the 7 mv:odd
    // does, and mv="ev" is ignored (Nov 24, 2026). It reads mv>even and mv>"even" as the
    // name word mveven, which no name holds (Nov 27, 2026; LOC-69), and mv!=even reads as
    // "not even" here, where it finds nothing there (Ronny, Nov 24, 2026; #625).
    readsAsText: (value, comparison) =>
      (comparison === ":" || comparison === "=" || comparison === "!=") &&
      /^(even|odd)$/i.test(value),
  },
  devotion: { built: true, valueProblem: valueProblemOf(readDevotion) },
  produces: {
    built: true,
    plainValue: true,
    valueProblem: valueProblemOf((value) => readProducedMana(withoutMarks(value))),
  },
  ...statWords,
  ...textWords,
  // Sets, rarity, formats and dates (#40, built in five parts: #70 to #74), one
  // part at a time. Sets, collector numbers, set types and oracle IDs (#70): Scryfall
  // finds nothing for s, st and oracleid with any other comparison (Oct 30, 2026).
  s: {
    aliases: ["e", "set", "edition"],
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
    dropsFromValue: DOTS_DASHES_QUOTE_MARKS_AND_SPACES,
    valueProblem: (value) => problemOf(setsNamed(value)),
  },
  // Scryfall takes collector: and collectornumber: as cn: (Nov 23, 2026).
  cn: {
    aliases: ["number", "collector", "collectornumber"],
    built: true,
    comparesNumbers: true,
    // Any value with : or =, as a whole collector number: `cn:"84a"` finds 84a alone, and
    // `cn=+5` nothing, with no warning (research note §2). With another comparison a
    // quoted value is a name word, as every number word's is (asNameWord).
    readsAsText: (_, comparison) => comparison === ":" || comparison === "=",
  },
  // Scryfall takes settype: as st: (Nov 23, 2026).
  st: {
    aliases: ["settype"],
    values: setTypes,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
    dropsFromValue: DOTS_DASHES_QUOTE_MARKS_AND_SPACES,
  },
  oracleid: {
    built: true,
    comparisons: EQUALS,
    valueProblem: oracleIdProblem,
    dropsFromName: true,
  },

  // Blocks and set groups (#71): Scryfall finds nothing for b and g with any other
  // comparison (Oct 30, 2026).
  b: { aliases: ["block"], built: true, comparisons: EQUALS, dropsFromName: true },
  g: { aliases: ["group"], built: true, comparisons: EQUALS, dropsFromName: true },

  r: { aliases: ["rarity"], values: rarities, built: true },
  edhrec: {
    aliases: ["edhrecrank"],
    built: true,
    comparesNumbers: true,
    valueProblem: numberProblem,
  },

  // Formats and games (#73): Scryfall finds nothing for these with any other
  // comparison (f!=modern, game>arena; Oct 30, 2026). It takes legal: as f: (Nov 23,
  // 2026).
  f: {
    aliases: ["format", "legal"],
    values: formats,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  banned: { values: formats, built: true, comparisons: EQUALS, dropsFromName: true },
  restricted: {
    values: formats,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  game: { values: games, built: true, comparisons: EQUALS, dropsFromName: true },

  year: { built: true, comparesNumbers: true },
  date: { built: true, valueProblem: dateProblem },

  // Who drew a printing and how it looks (#41, built in three parts from #78). Artists
  // (#78): Scryfall finds nothing for a with any other comparison (a>avon; Oct 30,
  // 2026), and ignores artists:abc.
  a: { aliases: ["artist"], built: true, comparisons: EQUALS, dropsFromName: true },
  artists: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  // Watermarks, borders and stamps (#79): Scryfall finds nothing for these with any
  // other comparison (wm!=orzhov, border>black, stamp!=oval; Oct 30, 2026).
  wm: {
    aliases: ["watermark"],
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  // Scryfall finds nothing for an unknown border, with no warning (border:pink).
  border: { built: true, comparisons: EQUALS, dropsFromName: true },
  // Frames (#80): Scryfall finds nothing for frame with any other comparison
  // (frame!=2015, frame>2003; Oct 30, 2026).
  frame: {
    values: { ...frameEditions, ...frameEras, ...frameEffects },
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
    dropsFromValue: FRAME_MARKS,
  },
  stamp: {
    values: securityStamps,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  // A card's printing history (#42, built in parts from #123). Print counts (#123):
  // Scryfall ignores prints:abc ("Unknown keyword “prints”"; Nov 2, 2026).
  prints: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  sets: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  paperprints: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  papersets: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  illustrations: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  // New printings (#126): Scryfall finds nothing for new!=art and new>art, and ignores
  // a pattern ("Unknown regular expression keyword “new”"; Nov 2, 2026).
  new: {
    values: {
      ...listed("rarity art artist flavor frame", { built: true }),
      language: { noData: ALL_LANGUAGES },
    },
    comparisons: EQUALS,
    dropsFromName: true,
  },
  // in: (#124): a set code or name, set type, game or rarity, or a language, which we
  // can't answer. Scryfall finds nothing for in!=lea, and ignores a pattern ("Unknown
  // regular expression keyword “in”"). It reads in>rare and in<rare as a name holding
  // "inrare", as the plain word inrare is: 1 card, Shinra Reinforcements (and in>lea
  // Jurin, Leading the Charge; Nov 2, 2026). We ignore them, with a warning.
  in: {
    values: languages,
    otherValues: true,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
    dropsFromValue: DOTS_DASHES_QUOTE_MARKS_AND_SPACES,
  },
  // Layouts (#559): Scryfall finds nothing for layout!=token, layout>token and
  // layout:tok, and ignores a pattern ("Unknown regular expression keyword “layout”";
  // Nov 23, 2026).
  layout: {
    values: layouts,
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
    dropsFromValue: DOTS_DASHES_QUOTE_MARKS_AND_SPACES,
  },
  // `not:x` is a negated `is:x`. Scryfall reads is=partner as is:partner (#130; Ronny,
  // Nov 2, 2026: match it), and finds nothing for is!=, is> and is<.
  is: {
    aliases: ["has", "not"],
    values: isValues,
    comparisons: EQUALS,
    takesQuotes: false,
    dropsFromValue: UNDERSCORES_AND_LONE_HYPHENS,
  },
  // Tags
  // Art tags (#118): as function tags, Scryfall finds nothing for art!=, art> and
  // art<, and ignores a pattern ("Unknown regular expression keyword “art”"; Nov 2, 2026).
  art: {
    aliases: ["atag", "arttag"],
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  // Function tags (#117): Scryfall finds nothing for otag!=, otag> and otag<, and
  // ignores a pattern ("Unknown regular expression keyword “otag”"; Nov 2, 2026).
  function: {
    aliases: ["otag", "oracletag"],
    built: true,
    comparisons: EQUALS,
    dropsFromName: true,
  },
  // Copy words (the fitting copy rule, docs/agents/search-words.md), our own `shop:` and
  // `shopprice` among them (decision 68); the finishes are is: words. Languages (#108):
  // Scryfall's lang: finds nothing with any other comparison (lang!=ja, lang>ja) and
  // ignores a pattern ("Unknown regular expression keyword “lang”"; Nov 1, 2026).
  lang: {
    aliases: ["language"],
    built: true,
    comparisons: EQUALS,
    valueProblem: valueProblemOf(readLanguage),
    dropsFromName: true,
  },
  // Prices (#109): usd is TCGplayer's market price, shopprice the shop's price for its copy.
  usd: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  // The printing's foil market price (#559; decision 99). Scryfall takes foilusd too
  // (Nov 23, 2026).
  usdfoil: {
    aliases: ["foilusd"],
    built: true,
    comparesNumbers: true,
    valueProblem: numberProblem,
  },
  shopprice: { built: true, comparesNumbers: true, valueProblem: numberProblem },
  // Shops (#110): our own, a shop's slug or part of its name, as `shop:okc` or
  // `shop:"gaming hoard"`.
  shop: { built: true, comparisons: EQUALS },
  // No data for these
  cube: { noData: "Scryfall doesn't publish its cube lists", dropsFromName: true },
  // Scryfall's lore: reads names, rules text, flavour text and the type line (#559;
  // research note §2, "layout:, usdfoil, the other promo types and lore:").
  lore: {
    noData: "we can't answer it as Scryfall does: it reads card names otherwise than name: does",
    dropsFromName: true,
  },
  eur: { noData: NO_EUROS, comparesNumbers: true },
  tix: { noData: NO_TIX, comparesNumbers: true },
  // Options
  order: {
    aliases: ["sort"],
    kind: "display-option",
    takesQuotes: false,
    // Scryfall ignores order=cmc ("Unknown keyword “order”") and finds nothing for
    // order>cmc, with no warning (Nov 2, 2026).
    comparisons: [":"],
    values: {
      // By name, mana value and release date (#140): research note §2, "order: and
      // direction:". Each built value's keys are in ORDERS (src/db/search/order.ts), its
      // direction without direction: in DEFAULT_DIRECTIONS (display-options.ts).
      // Scryfall takes order:mv and order:manavalue as order:cmc (Nov 2, 2026).
      ...listed("name cmc/mv/manavalue released", { built: true }),
      // By power (pow), toughness (tou) and EDHREC rank (#141): research note §2,
      // "order:power, order:toughness and order:edhrec".
      ...listed("power/pow toughness/tou edhrec", { built: true }),
      // By rarity, set code and artist (#142): research note §2, "order:rarity,
      // order:set and order:artist".
      ...listed("rarity set artist", { built: true }),
      // By Penny Dreadful rank (pd) and preview date (#146): research note §2,
      // "order:penny and order:spoiled".
      ...listed("penny/pd spoiled", { built: true }),
      // By colour, then colourless cards and lands by colour identity (#143): research
      // note §2, "order:color". Scryfall doesn't know colors, colour or ci there.
      ...listed("color", { built: true }),
      // By market price, and our own shopprice, the lowest fitting shop price (#145):
      // research note §2, "order:usd and order:shopprice".
      ...listed("usd shopprice", { built: true }),
      // imageupdated isn't listed (#147): Scryfall's syntax guide names it, but its search
      // ignores it, "Unknown order choice" (Nov 2, 2026), so it is unknown here too.
      eur: { noData: NO_EUROS },
      tix: { noData: NO_TIX },
      review: { noData: "it's Scryfall's own order for reviewing sets, which it doesn't publish" },
    },
  },
  // dir: is Scryfall's alias, and direction=desc is ignored there as order=cmc is (#140).
  direction: {
    aliases: ["dir"],
    kind: "display-option",
    takesQuotes: false,
    comparisons: [":"],
    values: listed("asc desc", { built: true }),
  },
  prefer: {
    kind: "display-option",
    dropsFromValue: DOTS_DASHES_AND_QUOTE_MARKS,
    // Scryfall ignores prefer=oldest ("Unknown keyword “prefer”") and finds nothing for
    // prefer>oldest, with no warning (Nov 2, 2026).
    comparisons: [":"],
    values: {
      // `best`, the form's default, is no preference: as if `prefer:` were left out.
      // Each built value's pick is in PREFERENCES (src/db/search/representative.ts).
      // By date (#136): research note §2, "prefer:oldest, newest and best".
      ...listed("best oldest newest", { built: true }),
      // By kind of printing (#137): research note §2, "prefer: by kind of printing".
      ...listed(`promo default atypical/nondefault universesbeyond/ub notuniversesbeyond/notub`, {
        built: true,
      }),
      // By market price (#144): research note §2, "prefer:usd-low, usd-high and
      // cheapest:usd".
      ...listed("usd-low usd-high", { built: true }),
      ...listed("eur-low eur-high", { noData: NO_EUROS }),
      ...listed("tix-low tix-high", { noData: NO_TIX }),
    },
  },
  unique: {
    kind: "display-option",
    takesQuotes: false,
    // Scryfall ignores unique=prints ("Unknown keyword “unique”") and finds nothing for
    // unique>prints, with no warning (Nov 2, 2026).
    comparisons: [":"],
    values: {
      // One result per card, the default, or per printing (#138): research note §2,
      // "unique:prints". Each value's results are keyed in RESULT_KEYS
      // (src/db/search/engine.ts).
      ...listed("cards prints/printings", { built: true }),
      // Per artwork (#139): research note §2, "unique:art".
      ...listed("art/arts", { built: true }),
    },
  },
  // A test of the printing on Scryfall, not a display option: its card's cheapest
  // printing (#144; research note §2, "prefer:usd-low, usd-high and cheapest:usd").
  // Scryfall takes cheapest=usd as cheapest:usd and finds nothing for cheapest>usd,
  // with no warning (Nov 2, 2026).
  cheapest: {
    comparisons: EQUALS,
    dropsFromName: true,
    values: { usd: { built: true }, eur: { noData: NO_EUROS }, tix: { noData: NO_TIX } },
  },
  include: {
    kind: "display-option",
    switches: true,
    takesQuotes: false,
    // include:extras (#99) can't be negated: -include:extras is include:extras, as on
    // Scryfall.
    values: { extras: { built: true, aliases: ["extra"] }, unstocked: { built: true } },
  },
  display: {
    kind: "display-option",
    noData: "it only changes the layout of Scryfall's own pages",
  },
};

// Every spelling, lower-cased and as `read` reads it, mapped to its canonical word, or
// value within a word.
function spellings(
  table: Record<string, ValueSpec>,
  read: (spelling: string) => string,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const [name, spec] of Object.entries(table)) {
    for (const spelling of [name, ...(spec.aliases ?? [])]) {
      const key = read(spelling.toLowerCase());
      const other = map.get(key);
      if (other !== undefined && other !== name) {
        throw new Error(`"${spelling}" spells both ${other} and ${name}`);
      }
      map.set(key, name);
    }
  }
  return map;
}

export const SEARCHED: Treatment = { kind: "searched" };

function treatment(spec: ValueSpec): Treatment {
  return spec.noData ? { kind: "no-data", reason: spec.noData } : SEARCHED;
}

function readValue(marks: RegExp | undefined, value: string): string {
  if (!marks) return value;
  if (
    marks === UNDERSCORES_AND_LONE_HYPHENS &&
    !value.includes("_") &&
    !value.includes("-") &&
    !value.includes("\u2011")
  ) {
    return value;
  }
  return value.replace(marks, "");
}

interface ValueTable {
  spellings: Map<string, string>;
  treatments: Map<string, Treatment>;
  marks: RegExp | undefined;
  minLen: number;
  maxLen: number;
}

const COMP_ANY = 0;
const COMP_EQUALS = 1;
const COMP_COLON = 2;
const COMP_LIST = 3;
type ComparisonKind = typeof COMP_ANY | typeof COMP_EQUALS | typeof COMP_COLON | typeof COMP_LIST;

export interface CompiledWord {
  word: string;
  defaultTreatment: Treatment;
  noData: boolean;
  alwaysSearchedOnEquals: boolean;
  comparisonKind: ComparisonKind;
  comparisons: Comparison[] | undefined;
  badComparison: Treatment | undefined;
  patterns: boolean;
  noPattern: Treatment;
  takesQuotes: boolean;
  noQuotes: Treatment;
  plainValue: boolean;
  comparesNumbers: boolean;
  readsAsText: ((value: string, comparison: Comparison) => boolean) | undefined;
  readsOtherComparisonsAsName: boolean;
  valueProblem: ((value: string, comparison: Comparison) => string | undefined) | undefined;
  values: ValueTable | undefined;
  otherValues: boolean;
  dropsFromName: boolean;
}

function comparisonKindOf(comparisons: Comparison[] | undefined): ComparisonKind {
  if (!comparisons) return COMP_ANY;
  if (comparisons.length === 2 && comparisons[0] === ":" && comparisons[1] === "=") {
    return COMP_EQUALS;
  }
  if (comparisons.length === 1 && comparisons[0] === ":") return COMP_COLON;
  return COMP_LIST;
}

function badComparisonOf(
  word: string,
  comparisons: Comparison[] | undefined,
): Treatment | undefined {
  if (!comparisons) return undefined;
  const quoted = comparisons.map((c) => `"${c}"`);
  return { kind: "unknown", reason: `${word}: takes only ${quoted.join(", ")}` };
}

function buildValueTable(values: Record<string, ValueSpec>, marks: RegExp | undefined): ValueTable {
  const spellingMap = spellings(values, (spelling) => readValue(marks, spelling));
  const treatments = new Map<string, Treatment>();
  let minLen = Infinity;
  let maxLen = 0;
  for (const [key, canonical] of spellingMap) {
    if (key.length < minLen) minLen = key.length;
    if (key.length > maxLen) maxLen = key.length;
    treatments.set(key, treatment(values[canonical]!));
  }
  return { spellings: spellingMap, treatments, marks, minLen, maxLen };
}

const compiledWords = new Map<string, CompiledWord>();
const displayOptionWords = new Set<string>();
const switchOptionWords = new Set<string>();
const valueMarks = new Map<string, RegExp>();
const valueSpellings = new Map<string, ValueTable>();
let minDisplayOptionLength = Infinity;
let minSwitchOptionLength = Infinity;

for (const [word, spec] of Object.entries(searchWords)) {
  if (spec.kind === "display-option") {
    displayOptionWords.add(word);
    if (word.length < minDisplayOptionLength) minDisplayOptionLength = word.length;
  }
  if (spec.switches === true) {
    switchOptionWords.add(word);
    if (word.length < minSwitchOptionLength) minSwitchOptionLength = word.length;
  }
  if (spec.dropsFromValue) valueMarks.set(word, spec.dropsFromValue);
  const values = spec.values ? buildValueTable(spec.values, spec.dropsFromValue) : undefined;
  if (values) valueSpellings.set(word, values);
  const defaultTreatment = treatment(spec);
  const noData = Boolean(spec.noData);
  const comparisonKind = comparisonKindOf(spec.comparisons);
  const patterns = spec.patterns === true;
  const takesQuotes = spec.takesQuotes !== false;
  const comparesNumbers = spec.comparesNumbers === true;
  compiledWords.set(word, {
    word,
    defaultTreatment,
    noData,
    alwaysSearchedOnEquals:
      !noData &&
      comparisonKind === COMP_EQUALS &&
      patterns &&
      takesQuotes &&
      !comparesNumbers &&
      spec.valueProblem === undefined &&
      values === undefined &&
      defaultTreatment === SEARCHED,
    comparisonKind,
    comparisons: spec.comparisons,
    badComparison: badComparisonOf(word, spec.comparisons),
    patterns,
    noPattern: { kind: "unknown", reason: `${word}: takes no pattern` },
    takesQuotes,
    noQuotes: { kind: "unknown", reason: `${word}: takes no quoted value` },
    plainValue: spec.plainValue === true,
    comparesNumbers,
    readsAsText: spec.readsAsText,
    readsOtherComparisonsAsName: spec.readsOtherComparisonsAsName === true,
    valueProblem: spec.valueProblem,
    values,
    otherValues: spec.otherValues === true,
    dropsFromName: spec.dropsFromName === true,
  });
}

function hasUpperOrNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = codeAt(text, i);
    if ((code >= 65 && code <= 90) || code >= 128) return true;
  }
  return false;
}

function isLowerAsciiAlnum(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = codeAt(text, i);
    if ((code < 97 || code > 122) && (code < 48 || code > 57)) return false;
  }
  return true;
}

function lookupValue<T>(
  map: Map<string, T>,
  marks: RegExp | undefined,
  minLen: number,
  maxLen: number,
  typed: string,
): T | undefined {
  const len = typed.length;
  if (len < minLen) return undefined;
  if (!marks) {
    if (len > maxLen) return undefined;
    const direct = map.get(typed);
    if (direct !== undefined) return direct;
    if (!hasUpperOrNonAscii(typed)) return undefined;
    return map.get(typed.toLowerCase());
  }
  if (len <= maxLen) {
    const direct = map.get(typed);
    if (direct !== undefined) return direct;
  }
  if (isLowerAsciiAlnum(typed)) return undefined;
  const read = readValue(marks, typed);
  if (read.length < minLen || read.length > maxLen) return undefined;
  if (read !== typed) {
    const cleaned = map.get(read);
    if (cleaned !== undefined) return cleaned;
  }
  if (!hasUpperOrNonAscii(read)) return undefined;
  return map.get(read.toLowerCase());
}

// The value as `word` reads it: without the marks Scryfall drops from the word's values
// (`s:d.tk` is `s:dtk`), else as typed.
export function valueAsRead(word: string, value: string): string {
  return readValue(valueMarks.get(word), value);
}

// The sets an s: value names, as Scryfall reads it: split at its commas, the commas at the
// end left out, then each set without the spaces around it, a tab or a no-break space
// too; s: drops its marks from each set only when it looks the set up. t:dragon s:dtk,m19
// gives s:dtk's 26 cards and s:m19's 13, 39 in all; s:dtk, and s:"dtk ," give 26; a set
// made only of marks names none (s:. and s:! nothing, s:dtk,.,m19 39). A set left blank
// ignores the term: s:,dtk, s:dtk,,m19, s:, s:" " and s:"dtk, " give t:dragon's 428,
// "You must provide at least one set code" (Nov 24, 2026; #635).
export function setsNamed(value: string): Read<string[]> {
  const typed = value.split(",");
  while (typed.at(-1) === "") typed.pop();
  const sets = typed.map((set) => set.trim());
  if (sets.length > 0 && !sets.includes("")) return { ok: true, value: sets };
  return { ok: false, problem: `"${value}" leaves a set blank` };
}

const compiledSpellings = new Map<string, CompiledWord>();
let maxWordLength = 0;
for (const [spelling, canonical] of spellings(searchWords, (spelling) => spelling)) {
  if (spelling.length > maxWordLength) maxWordLength = spelling.length;
  compiledSpellings.set(spelling, compiledWords.get(canonical)!);
}

interface CompiledSpelling {
  typed: string;
  spec: CompiledWord;
}

// The spellings made of lower-case letters alone, as states the reader steps through a
// letter at a time while it reads a word (the reader's level), so it knows the search
// word when the word ends without cutting it out of the text or looking it up. Each
// state has a step for each letter, `a` to `z`. NO_SPELLING stands for letters that
// start no spelling, and every step from it leads back to it.
export const NO_SPELLING = 0;
export const SPELLING_START = 1;
const LETTERS = 26;
const spellingSteps = new Array<number>(2 * LETTERS).fill(NO_SPELLING);
const lowerSpellings: (CompiledSpelling | undefined)[] = [undefined, undefined];
for (const [spelling, spec] of compiledSpellings) {
  if (!/^[a-z]+$/.test(spelling)) continue;
  let state = SPELLING_START;
  for (let i = 0; i < spelling.length; i += 1) {
    const step = state * LETTERS + spelling.charCodeAt(i) - 97;
    if (spellingSteps[step] === NO_SPELLING) {
      spellingSteps[step] = lowerSpellings.length;
      lowerSpellings.push(undefined);
      spellingSteps.push(...new Array<number>(LETTERS).fill(NO_SPELLING));
    }
    state = spellingSteps[step]!;
  }
  lowerSpellings[state] = { typed: spelling, spec };
}
if (lowerSpellings.length > 0x7fff) throw new Error("Too many spelling states for an Int16Array");
const SPELLING_STEPS = Int16Array.from(spellingSteps);

// The state after `state` and the letter `code`, from `a` (97) to `z` (122).
export function spellingAfter(state: number, code: number): number {
  return SPELLING_STEPS[state * LETTERS + code - 97]!;
}

// The search word the letters that led to `state` spell, if they spell one.
export function lowerSpellingAt(state: number): CompiledSpelling | undefined {
  return lowerSpellings[state];
}

// The compiled search word for a word as typed (`type` gives `t`, and `flavor_text`
// `ft`), if there is one.
export function resolveSearchWord(typed: string): CompiledWord | undefined {
  const len = typed.length;
  if (len === 0) return undefined;
  if (len <= maxWordLength) {
    const direct = compiledSpellings.get(typed);
    if (direct !== undefined) return direct;
  }
  let hasUpper = false;
  let hasMark = false;
  for (let i = 0; i < len; i += 1) {
    const code = codeAt(typed, i);
    if (code === 95 || code === 45 || code === 8209) hasMark = true;
    else if ((code >= 65 && code <= 90) || code >= 128) hasUpper = true;
  }
  if (!hasUpper && !hasMark) return undefined;
  const lower = hasUpper ? typed.toLowerCase() : typed;
  if (hasUpper && lower.length <= maxWordLength) {
    const spec = compiledSpellings.get(lower);
    if (spec !== undefined) return spec;
  }
  if (!hasMark) return undefined;
  const droppedText = withoutUnderscoresAndHyphens(lower);
  if (droppedText.length > maxWordLength) return undefined;
  const dropped = compiledSpellings.get(droppedText);
  return dropped?.dropsFromName ? dropped : undefined;
}

// The listed value of `word` that `typed` spells (`edh` gives `commander` for f:,
// `surge_foil` `surgefoil` for is:), if there is one.
export function canonicalValue(word: string, typed: string): string | undefined {
  const table = valueSpellings.get(word);
  if (!table) return undefined;
  return lookupValue(table.spellings, table.marks, table.minLen, table.maxLen, typed);
}

export function isDisplayOption(word: string): boolean {
  return word.length >= minDisplayOptionLength && displayOptionWords.has(word);
}

// Whether the canonical word is a display option whose values are switches (include:).
export function isSwitchOption(word: string): boolean {
  return word.length >= minSwitchOptionLength && switchOptionWords.has(word);
}

function compiledReadsNoNumber(
  spec: CompiledWord,
  value: string,
  form: Term["form"],
  comparison: Comparison,
): boolean {
  if (!spec.comparesNumbers) return false;
  if (form !== "quoted" && (!value.startsWith("+") || !PLUS_SIGNED.test(value))) return false;
  return !spec.readsAsText?.(value, comparison);
}

// Whether Scryfall reads a term as the name word of its whole text (asNameWord): with
// any comparison but : and =, a text or name word's plain or quoted value (LOC-138), and
// a number word's value in quotes (#641) or plain and no number or stat (LOC-69), unless
// the word reads that value as text (readsAsText). A plain value with a plus sign before
// a number, a dot, a star or an X, Y or Z (PLUS_SIGNED) is none: it finds nothing
// (readsNoNumber), as pow>+1 does on Scryfall, where pow>+er is the name word pow+er.
export function compiledReadsAsName(
  spec: CompiledWord,
  value: string,
  form: Term["form"],
  comparison: Comparison,
): boolean {
  if (comparison === ":" || comparison === "=" || form === "regex") return false;
  if (spec.readsOtherComparisonsAsName) return true;
  if (!spec.comparesNumbers || spec.readsAsText?.(value, comparison)) return false;
  if (form === "quoted") return true;
  return !PLUS_SIGNED.test(value) && !readNumberValue(value).ok;
}

// A number word's value Scryfall takes as no number: one in quotes, as "1", or with a
// plus sign, as +1.
export function readsNoNumber(term: Pick<Term, "word" | "value" | "form" | "comparison">): boolean {
  const spec = compiledWords.get(term.word);
  return spec !== undefined && compiledReadsNoNumber(spec, term.value, term.form, term.comparison);
}

// The name word Scryfall reads a term as, where compiledReadsAsName says so: the whole
// term as typed, of which a name word drops the comparison's < > and !, the quote marks
// and the spaces, and keeps an =. After t:creature date<2026-11-01, pow>"er" and pow>er
// find the 17 cards power does, pow>"der" powder's 2, power>"." power's 17, usd>"."
// usd's 22, cn>"ish" Arctic Nishoba and t>goblin the 6 of tgoblin, and pow>="." and
// t>="" nothing, as no name holds pow= or t= (Nov 26 and 27, 2026; research note §2,
// "Numbers in quotes").
export function asNameWord(term: Term): Term | undefined {
  const spec = compiledWords.get(term.word);
  if (!spec || !compiledReadsAsName(spec, term.value, term.form, term.comparison)) return undefined;
  return {
    ...term,
    word: "name",
    typed: "",
    comparison: ":",
    value: `${term.typed}${term.comparison}${term.value}`,
    form: "plain",
    exact: false,
  };
}

// Where the reader ends a number word's plain value, or undefined where it keeps it
// whole: after its first number, or after the stat it names when no number comes first,
// as every number word compares with a stat (`t:creature date<2026-11-01 usd>toux` and
// `usd>tou x` give 223 cards on Scryfall; #628).
export function leadingValue(value: string): string | undefined {
  return leadingNumber(value) ?? leadingSide(value);
}

// How search treats a term, from its canonical search word (or the word as typed
// when there is none), compiled word spec, comparison, value and how the value was written.
export function treatTerm(
  word: string,
  spec: CompiledWord | undefined,
  comparison: Comparison,
  value: string,
  form: Term["form"],
): Treatment {
  if (!spec) return { kind: "unknown", reason: `unknown search word "${word}"` };
  if (spec.alwaysSearchedOnEquals && (comparison === ":" || comparison === "=")) return SEARCHED;
  // A name word (asNameWord) needs none of the word's data: eur>"." too.
  if (compiledReadsAsName(spec, value, form, comparison)) return SEARCHED;
  if (spec.noData) return spec.defaultTreatment;
  if (spec.comparisonKind !== COMP_ANY) {
    const accepted =
      spec.comparisonKind === COMP_EQUALS
        ? comparison === ":" || comparison === "="
        : spec.comparisonKind === COMP_COLON
          ? comparison === ":"
          : spec.comparisons!.includes(comparison);
    if (!accepted) return spec.badComparison!;
  }
  if (form !== "plain") {
    if (form === "regex" && !spec.patterns) return spec.noPattern;
    if (form === "quoted" && !spec.takesQuotes) return spec.noQuotes;
  }
  if (spec.comparesNumbers) {
    if (compiledReadsNoNumber(spec, value, form, comparison)) {
      if (comparison !== ":" && comparison !== "=") return spec.defaultTreatment;
      const why = form === "quoted" ? "is in quotes" : "has a plus sign";
      return { kind: "unknown", reason: `${word}: "${value}" ${why}` };
    }
    if (form === "plain" && isOutOfRange(value)) {
      return { kind: "unknown", reason: `${word}: "${value}" is out of range` };
    }
  }
  if (spec.valueProblem !== undefined) {
    const problem = spec.valueProblem(value, comparison);
    if (problem) return { kind: "unknown", reason: `${word}: ${problem}` };
  }
  if (spec.values === undefined) return spec.defaultTreatment;
  const valueTreatment = lookupValue(
    spec.values.treatments,
    spec.values.marks,
    spec.values.minLen,
    spec.values.maxLen,
    value,
  );
  if (valueTreatment !== undefined) return valueTreatment;
  if (spec.otherValues) return spec.defaultTreatment;
  return { kind: "unknown", reason: `unknown value "${value}" for ${word}:` };
}

// Every built value from a word's list, as a search of its own (`is:default`,
// `f:commander`), for `npm run search -- --every-word`, which times each one alone on
// the full card database. A display option isn't a search on its own, so each of its
// values goes on the broadest search, with every printing and every shop's stock in
// play: `unique:art` timed out there while a narrow search stayed fast (#139).
export function everyBuiltListedValue(): string[] {
  const searches = Object.entries(searchWords).flatMap(([word, spec]) =>
    Object.entries(spec.values ?? {})
      .filter(([, value]) => value.built && !value.noData)
      .map(([value]) =>
        spec.kind === "display-option" ? `${BROADEST} ${word}:${value}` : `${word}:${value}`,
      ),
  );
  return [...new Set(searches)];
}

const BROADEST = "game:paper include:unstocked";

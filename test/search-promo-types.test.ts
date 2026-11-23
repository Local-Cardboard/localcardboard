import { describe, expect, it } from "vitest";
import { everyPrinting, searchData } from "./search-data";
import { editedLine, promoKindLines } from "./search-fixtures";

// The promo types #91 didn't build (#559): every other promo type in Scryfall's card
// data is an is: word of its own, as Scryfall's search reads it (research note §2,
// "The other promo types"). Copied by hand from the note, so the test checks words.ts
// against it, not itself.
const OTHER_PROMO_TYPES = `
  boosterfun boxtopper brawldeck bringafriend bundle chocobotrackfoil commanderparty
  commanderpromo concept confettifoil cosmicfoil dazzlefoil dossier doubleexposure
  doublerainbow draculaseries draftweekend dragonscalefoil duels embossed event
  facetfoil ffi ffii ffiii ffiv ffix ffv ffvi ffvii ffviii ffx ffxi ffxii ffxiii
  ffxiv ffxv ffxvi firstplacefoil gilded gleaminggold godzillaseries halofoil
  headliner imagine invisibleink japanshowcase jpwalker magnified manafoil metal
  moonlitland neonink oilslick openhouse plastic playpromo portrait poster
  premiereshop promopack rainbowfoil raisedfoil ravnicacity resale ripplefoil
  schinesealtart scroll serialized setextension silverfoil silverscroll
  singularityfoil sldbonus sourcematerial standardshowdown stepandcompleat
  storechampionship textured themepack thick tourney upsidedown upsidedownback vault
  wizardsplaynetwork
`
  .trim()
  .split(/\s+/);

// One made-up printing of Grizzly Bears for each, with that promo type alone.
const bears = promoKindLines.find((line) => line.includes('"name": "Grizzly Bears"'))!;
const madeUp = OTHER_PROMO_TYPES.map((promoType, i) =>
  editedLine(bears, i + 1, { promo_types: [promoType] }),
);
const printingOf = (promoType: string) =>
  `Grizzly Bears 10e s${OTHER_PROMO_TYPES.indexOf(promoType) + 1}`;

searchData({ printings: [bears, ...madeUp], control: "Grizzly Bears" });

describe("the other promo types", () => {
  // Scryfall, --unique prints --extras: is:boosterfun 9,481 printings, is:promopack
  // 2,742, is:serialized 299, is:ripplefoil 359, is:ffvii 230, is:thick 98, and every
  // other one of these at least 1 (Nov 23, 2026).
  it("each find the printings with that promo type", { timeout: 30_000 }, async () => {
    for (const promoType of OTHER_PROMO_TYPES) {
      expect(await everyPrinting(`is:${promoType}`), promoType).toEqual([printingOf(promoType)]);
    }
  });

  it("read has: as is:, and not: as -is:", async () => {
    for (const promoType of ["boosterfun", "promopack", "serialized"]) {
      expect(await everyPrinting(`has:${promoType}`), promoType).toEqual([printingOf(promoType)]);
      expect(await everyPrinting(`not:${promoType}`), promoType).not.toContain(
        printingOf(promoType),
      );
      expect(await everyPrinting(`not:${promoType}`), promoType).toHaveLength(madeUp.length);
    }
  });
});

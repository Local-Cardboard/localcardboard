import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cardDetails, type StoredPrinting } from "@/db/card-details";
import { syntheticPrinting } from "../scryfall-fixtures";
import { runs } from "./runs";

type Links = Partial<Record<"thumb" | "grid" | "display", string>> | null | undefined;
type Text = string | null | undefined;
interface Side {
  oracle_text: Text;
  mana_cost: Text;
  flavor_text: Text;
  artist: Text;
  image_uris: Links;
}

const linksOf = (who: string) => ({
  thumb: `/${who}/thumb.webp`,
  grid: `/${who}/grid.webp`,
  display: `/${who}/display.webp`,
});
// Scryfall can leave a field out, send null, send "" or fill it. A picture needs all its sizes.
const side = (who: string): fc.Arbitrary<Side> => {
  const text = (words: string) => fc.constantFrom<Text[]>(undefined, null, "", words, words);
  const { thumb, grid } = linksOf(who);
  return fc.record({
    oracle_text: text(`${who} draws a card.`),
    mana_cost: text(`{${who}}`),
    flavor_text: text(`${who} sighs.`),
    artist: text(`Painter of ${who}`),
    image_uris: fc.constantFrom<Links[]>(undefined, null, { thumb, grid }, linksOf(who)),
  });
};
const faces = fc
  .integer({ min: 0, max: 4 })
  .chain((count) => fc.tuple(...Array.from({ length: count }, (_, n) => side(`face ${n}`))));

const printing = JSON.parse(syntheticPrinting(1)) as StoredPrinting;
function detailsOf(card: Side, faces: readonly Side[]) {
  const cardFaces = faces.map((face, n) => ({ ...face, name: `Face ${n}` }));
  const data = { ...printing, ...card, card_faces: faces.length > 0 ? cardFaces : undefined };
  const row = {
    scryfall_id: printing.id,
    oracle_id: null,
    card_key: printing.id,
    type_line: "Instant",
    set_id: null,
    data: data as StoredPrinting,
  };
  return cardDetails(row, {});
}

const BLANK: Side = {
  oracle_text: "",
  mana_cost: "",
  flavor_text: "",
  artist: "",
  image_uris: undefined,
};
const FILLED = (who: string): Side => ({
  oracle_text: `${who} draws a card.`,
  mana_cost: `{${who}}`,
  flavor_text: `${who} sighs.`,
  artist: `Painter of ${who}`,
  image_uris: linksOf(who),
});

describe("a printing's details", () => {
  // (#954)
  it("give a card with no text of its own its faces' text, and null, never an empty text, when no face has any", () => {
    fc.assert(
      fc.property(side("card"), faces, (card, faces) => {
        const joined = (field: "oracle_text" | "mana_cost" | "flavor_text", between: string) => {
          const own = card[field];
          if (typeof own === "string" && own.length > 0) return own;
          let all: string | null = null;
          for (const { [field]: part } of faces) {
            if (typeof part !== "string" || part.length === 0) continue;
            all = all === null ? part : `${all}${between}${part}`;
          }
          return all;
        };
        const filled = (own: Text) => (own === undefined || own === "" ? null : own);
        const details = detailsOf(card, faces);
        expect({
          rules: details.card.oracleText,
          cost: details.card.manaCost,
          flavor: details.printing.flavorText,
          artist: details.printing.artist,
          faces: details.faces.map((face) => [
            face.oracleText,
            face.manaCost,
            face.flavorText,
            face.artist,
          ]),
        }).toEqual({
          rules: joined("oracle_text", "\n//\n"),
          cost: joined("mana_cost", " // "),
          flavor: joined("flavor_text", "\n//\n"),
          artist: filled(card.artist),
          faces: faces.map((face) => [
            filled(face.oracle_text),
            filled(face.mana_cost),
            filled(face.flavor_text),
            filled(face.artist),
          ]),
        });
      }),
      { ...runs(300), examples: [[BLANK, [FILLED("face 0"), FILLED("face 1")]]] },
    );
  });

  // (#964)
  it("show each face with the card's one picture, or else with its own, or else with none", () => {
    fc.assert(
      fc.property(side("card"), faces, (card, faces) => {
        const pictureOf = ({ image_uris }: Side) =>
          image_uris && "display" in image_uris ? image_uris : null;
        const expected = faces.map((face) => pictureOf(card) ?? pictureOf(face));
        const shown = detailsOf(card, faces).faces.map(({ image }) => image && image.urls);
        expect(shown).toEqual(expected);
      }),
      { ...runs(300), examples: [[BLANK, [BLANK, FILLED("face 1")]]] },
    );
  });
});

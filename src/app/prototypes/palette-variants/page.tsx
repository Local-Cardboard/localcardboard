import "../prototype.css";
import "./variants.css";
import { sql } from "drizzle-orm";
import { connection } from "next/server";
import shops from "../../../../data/shops.json";
import { getDb } from "@/db/client";
import { suggest } from "@/db/search/suggest";
import { isShown } from "@/db/shown-printings";
import { PaletteVariantsHarness } from "./harness";
import { loadCardPrintings } from "./load-printings";
import type { InitialPaletteSeed, Recent } from "./types";

const cardExamples = [
  { name: "Lightning Bolt", setCode: "m11" },
  { name: "Sol Ring", setCode: "cmm" },
  { name: "Counterspell", setCode: "dmr" },
  { name: "Birds of Paradise", setCode: "dmr" },
  { name: "Swords to Plowshares", setCode: "cmm" },
  { name: "Arcane Signet", setCode: "eld" },
];

const shopExamples = [
  "dragonslayer-games-tulsa",
  "dice-addiction-tulsa",
  "wizards-asylum-tulsa",
  "board-wipe-owasso",
  "chronoforge-broken-arrow",
  "brick-and-board-glenpool",
];

export default async function PaletteVariantsPage({
  searchParams,
}: {
  searchParams: Promise<{ v?: string | string[] }>;
}) {
  await connection();
  const params = await searchParams;
  const rawV = Array.isArray(params.v) ? params.v[0] : params.v;
  const parsedV = parseInt(rawV ?? "", 10);
  const initialVariantIndex = parsedV >= 1 && parsedV <= 4 ? parsedV - 1 : 0;
  const db = getDb();
  const pairs = cardExamples.map(({ name, setCode }) => sql`(${name}, ${setCode})`);
  const selected = sql.join(pairs, sql`, `);

  const [printings, lightSuggest, solSuggest] = await Promise.all([
    db.execute<{ name: string; setName: string; image: string }>(
      sql`
        SELECT DISTINCT ON (name) name, data->>'set_name' AS "setName",
          data->'image_uris'->>'grid' AS image
        FROM card_printing
        WHERE ${isShown} AND lang = 'en'
          AND (name, set_code) IN (${selected})
          AND data->'image_uris'->>'grid' IS NOT NULL
        ORDER BY name, highres_image DESC, collector_number
      `,
      "objects",
    ),
    suggest(db, "light"),
    suggest(db, "Sol Ring"),
  ]);

  const lightNames = lightSuggest.mode === "name" ? lightSuggest.names : [];
  const boltCard = lightNames.find((s) => s.name === "Lightning Bolt") ?? lightNames[0] ?? null;
  const solCard =
    solSuggest.mode === "name"
      ? (solSuggest.names.find((s) => s.name === "Sol Ring") ?? solSuggest.names[0] ?? null)
      : null;

  const boltPrintings = boltCard
    ? await loadCardPrintings(boltCard.cardKey, boltCard.face, "25")
    : null;

  const seed: InitialPaletteSeed = {
    query: "light",
    suggestions: lightNames,
    highlightedCard: boltCard,
    highlightedPrintings: boltPrintings,
  };

  const initialRecent: Recent[] = [
    ...(boltCard ? [{ kind: "card" as const, text: boltCard.name, card: boltCard }] : []),
    ...(solCard ? [{ kind: "card" as const, text: solCard.name, card: solCard }] : []),
    { kind: "syntax" as const, text: "t:goblin c:r" },
    {
      kind: "set" as const,
      text: "Modern Horizons 2",
      set: {
        key: "mh2",
        name: "Modern Horizons 2",
        code: "mh2",
        released: "2021-06-18",
        cards: 492,
      },
    },
    {
      kind: "shop" as const,
      text: "Board Wipe",
      shop: {
        key: "board-wipe-owasso",
        name: "Board Wipe",
        street: "12656 E 86th Pl N",
        place: "Owasso, OK",
        phone: "(918) 376-4369",
      },
    },
  ];

  const cardsByName = new Map(printings.map((printing) => [printing.name, printing]));
  const listedShops = new Map(shops.filter((shop) => shop.listed).map((shop) => [shop.slug, shop]));
  const cards = cardExamples.flatMap(({ name }) => cardsByName.get(name) ?? []);
  const localShops = shopExamples
    .flatMap((slug) => listedShops.get(slug) ?? [])
    .map(({ slug, name, street, city, state, website }) => ({
      slug,
      name,
      street,
      city,
      state,
      website,
    }));

  return (
    <PaletteVariantsHarness
      cards={cards}
      shops={localShops}
      seed={seed}
      initialRecent={initialRecent}
      initialVariantIndex={initialVariantIndex}
    />
  );
}

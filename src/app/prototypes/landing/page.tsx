import "../prototype.css";
import { sql } from "drizzle-orm";
import { connection } from "next/server";
import shops from "../../../../data/shops.json";
import { getDb } from "@/db/client";
import { isShown } from "@/db/shown-printings";
import { HomeScreenPrototype } from "./landing";

// Fixed selections for this design round. Art and set names come from the card database.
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

export default async function HomeScreenPrototypePage() {
  await connection();
  const pairs = cardExamples.map(({ name, setCode }) => sql`(${name}, ${setCode})`);
  const selected = sql.join(pairs, sql`, `);
  const printings = await getDb().execute<{ name: string; setName: string; image: string }>(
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
  );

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

  return <HomeScreenPrototype cards={cards} shops={localShops} />;
}

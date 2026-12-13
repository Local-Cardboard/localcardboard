import { z } from "zod";
import type { Finish } from "@/db/schema";
import { scryfallId } from "@/lib/scryfall/shapes";

const DEFAULT_INCLUDED_SECTIONS = [
  "main",
  "commander",
  "companion",
  "signature_spell",
  "sideboard",
  "attractions",
  "stickers",
  "contraptions",
] as const;
export const OPTIONAL_SECTIONS = ["maybe", "tokens", "planes", "schemes"] as const;
export const DECK_SECTIONS = [...DEFAULT_INCLUDED_SECTIONS, ...OPTIONAL_SECTIONS] as const;
const deckSection = z.enum(DECK_SECTIONS);

export type DeckSection = z.infer<typeof deckSection>;
export type OptionalSection = (typeof OPTIONAL_SECTIONS)[number];

export const MAX_ENTRIES = 1_000;
const MAX_COPIES = 999;
export const MAX_TEXT_LENGTH = 200;

const text = z
  .string()
  .max(MAX_TEXT_LENGTH)
  .refine((value) => !value.includes("\0"), "holds a NUL character");
// The text a lookup sends to PostgreSQL, which can't store half of a surrogate pair.
const lookupText = text.refine(
  (value) => !/\p{Surrogate}/u.test(value),
  "holds an unpaired surrogate",
);
const name = text.trim().min(1);

const deckEntry = z.strictObject({
  section: deckSection,
  quantity: z.int().min(1).max(MAX_COPIES),
  name: lookupText.trim().min(1),
  scryfallId: scryfallId.optional(),
  setCode: lookupText.optional(),
  collectorNumber: lookupText.optional(),
  lang: text.optional(),
  finish: z.enum(["nonfoil", "foil", "etched"] satisfies Finish[]).optional(),
  isAlter: z.boolean().optional(),
  isProxy: z.boolean().optional(),
});

const deckSource = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("moxfield"),
    publicId: text,
    name,
    format: text,
    visibility: z.enum(["public", "unlisted"]),
  }),
  z.strictObject({ kind: z.literal("paste") }),
]);

const deckLeftOut = z.strictObject({
  kind: z.enum(["unknown-board", "unparsed-line"]),
  label: text,
  detail: text,
});

export const deckListShape = z.strictObject({
  source: deckSource,
  entries: z.array(deckEntry).max(MAX_ENTRIES),
  leftOut: z.array(deckLeftOut).max(MAX_ENTRIES),
});

export type DeckEntry = z.infer<typeof deckEntry>;
export type DeckLeftOut = z.infer<typeof deckLeftOut>;
export type DeckList = z.infer<typeof deckListShape>;

export function includedSections(
  includeOptional: ReadonlySet<OptionalSection> = new Set(),
): ReadonlySet<DeckSection> {
  return new Set([...DEFAULT_INCLUDED_SECTIONS, ...includeOptional]);
}

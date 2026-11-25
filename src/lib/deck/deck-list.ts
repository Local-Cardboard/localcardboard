import { z } from "zod";
import type { Finish } from "@/db/schema";
import { scryfallId } from "@/lib/scryfall/shapes";

// A deck list (glossary): what a Moxfield deck or pasted text becomes, and the one shape
// both stages of checking a deck share (decision 126). The second stage gets it back from
// the player's page, so deckListShape bounds every field.

// The boards that count when a player checks a deck, then the ones the player can add
// (decision 127).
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
const deckSection = z.enum([...DEFAULT_INCLUDED_SECTIONS, ...OPTIONAL_SECTIONS]);

export type DeckSection = z.infer<typeof deckSection>;
export type OptionalSection = (typeof OPTIONAL_SECTIONS)[number];

const MAX_ENTRIES = 1_000;
const MAX_COPIES = 999;
const MAX_NAME_LENGTH = 200;

const text = z
  .string()
  .max(MAX_NAME_LENGTH)
  .refine((value) => !value.includes("\0"), "holds a NUL character");
const name = text.trim().min(1);

const deckEntry = z.strictObject({
  section: deckSection,
  quantity: z.int().min(1).max(MAX_COPIES),
  name,
  scryfallId: scryfallId.optional(),
  setCode: text.optional(),
  collectorNumber: text.optional(),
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

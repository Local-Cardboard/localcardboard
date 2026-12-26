import { z } from "zod";
import { type Condition, conditions, type Finish, finishes } from "@/db/schema";
import type { ShopStockLine } from "@/db/stock";
import { hasNulCharacter, hasUnpairedSurrogate, isStorableText } from "@/lib/parse";

function storable<T extends z.ZodType<string>>(schema: T): T {
  return schema
    .refine((value) => !hasNulCharacter(value), "has a NUL character (\\u0000)")
    .refine(
      (value) => !hasUnpairedSurrogate(value),
      "has half of a surrogate pair (\\uD800 to \\uDFFF) without the other half",
    );
}

const text = storable(z.string().min(1));

// One stock line as an arrival file lists it. Only its shape is checked here. The stock
// module refuses a printing that isn't stored, a language Scryfall doesn't use and a bad
// shop price. A line gives a count, or only whether it is in stock, never both.
const line = z
  .strictObject({
    scryfallId: text,
    finish: z.enum(finishes),
    condition: z.enum(conditions),
    lang: text,
    shopPrice: text.nullable(),
    quantity: z.int().optional(),
    inStock: z.boolean().optional(),
  })
  .refine((entry) => (entry.quantity === undefined) !== (entry.inStock === undefined), {
    message: "gives quantity or inStock, not both and not neither",
  })
  .transform(({ quantity, inStock, ...rest }): ShopStockLine =>
    quantity === undefined ? { ...rest, inStock: inStock! } : { ...rest, quantity },
  );

const stockFile = z.array(line);

const FINISH_SET: ReadonlySet<string> = new Set(finishes);
const CONDITION_SET: ReadonlySet<string> = new Set(conditions);
const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "scryfallId",
  "finish",
  "condition",
  "lang",
  "shopPrice",
  "quantity",
  "inStock",
]);

function isValidStorableText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && isStorableText(value);
}

// Fast-path validation for valid files; any invalid entry falls back to Zod so every
// error message and issue list stays bit-for-bit identical.
function fastParseStockFile(data: unknown): ShopStockLine[] | null {
  if (!Array.isArray(data)) return null;
  const out = new Array<ShopStockLine>(data.length);
  for (let i = 0; i < data.length; i++) {
    const raw = data[i];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const entry = raw as Record<string, unknown>;
    for (const key in entry) {
      if (!Object.hasOwn(entry, key) || !ALLOWED_KEYS.has(key)) return null;
    }
    const { scryfallId, finish, condition, lang, shopPrice, quantity, inStock } = entry;
    if (
      !isValidStorableText(scryfallId) ||
      typeof finish !== "string" ||
      !FINISH_SET.has(finish) ||
      typeof condition !== "string" ||
      !CONDITION_SET.has(condition) ||
      !isValidStorableText(lang) ||
      (shopPrice !== null && !isValidStorableText(shopPrice))
    ) {
      return null;
    }
    if (quantity !== undefined) {
      if (inStock !== undefined || !Number.isSafeInteger(quantity)) return null;
      out[i] = {
        scryfallId,
        finish: finish as Finish,
        condition: condition as Condition,
        lang,
        shopPrice,
        quantity: quantity as number,
      };
    } else if (typeof inStock === "boolean") {
      out[i] = {
        scryfallId,
        finish: finish as Finish,
        condition: condition as Condition,
        lang,
        shopPrice,
        inStock,
      };
    } else {
      return null;
    }
  }
  return out;
}

// Reads an arrival file: a JSON array of one shop's stock lines. The file names no shop
// and no time. The command names the shop, and the file's modified time is when the stock
// arrived. One error lists every problem.
export function parseStockFile(data: unknown): ShopStockLine[] {
  const fast = fastParseStockFile(data);
  if (fast) return fast;

  const result = stockFile.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const [index, ...field] = issue.path;
    if (typeof index !== "number") return issue.message;
    return `line ${index + 1}: ${field.join(".") || "entry"} ${issue.message}`;
  });
  throw new Error(`the stock file is invalid:\n${lines.join("\n")}`);
}

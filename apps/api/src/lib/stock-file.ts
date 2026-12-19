import { z } from "zod";
import { conditions, finishes } from "@/db/schema";
import type { ShopStockLine } from "@/db/stock";
import { hasNulCharacter, hasUnpairedSurrogate } from "@/lib/parse";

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

// Reads an arrival file: a JSON array of one shop's stock lines. The file names no shop
// and no time. The command names the shop, and the file's modified time is when the stock
// arrived. One error lists every problem.
export function parseStockFile(data: unknown): ShopStockLine[] {
  const result = stockFile.safeParse(data);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const [index, ...field] = issue.path;
    if (typeof index !== "number") return issue.message;
    return `line ${index + 1}: ${field.join(".") || "entry"} ${issue.message}`;
  });
  throw new Error(`the stock file is invalid:\n${lines.join("\n")}`);
}

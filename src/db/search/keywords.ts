import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

export const hasKeyword = (keywords: string[]): SQL => {
  const each = keywords.map((keyword) => {
    const between = `%|${keyword}|%`;
    return sql`${cardPrinting.foldedKeywords} LIKE ${between}`;
  });
  const anyOf = sql.join(each, sql` OR `);
  return sql`(${anyOf})`;
};

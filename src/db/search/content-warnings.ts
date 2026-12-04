import { sql } from "drizzle-orm";
import type { WordGroup } from "./word-group";

export const contentWarningWords: WordGroup = {
  isWords: {
    contentwarning: () => sql`false`,
  },
};

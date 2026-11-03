import { sql } from "drizzle-orm";
import type { WordGroup } from "./word-group";

// Printings with a content warning (decision 49).
export const contentWarningWords: WordGroup = {
  isWords: {
    // Search leaves out every printing with a content warning, so nothing is left for
    // is:contentwarning to match.
    contentwarning: () => sql`false`,
  },
};

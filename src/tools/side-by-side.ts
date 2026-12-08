import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import { search } from "@/db/search/engine";
import { readSearchList, runOursOnly, runSideBySide } from "@/db/search/side-by-side";
import { createHttpClient } from "@/lib/http-client";
import { savingSearch } from "@/lib/scryfall/saved-answers";
import { errorMessage } from "@/lib/error-message";

const NO_SHOP_AREA = { place: { lat: 0, lng: 0 }, miles: 1 };

try {
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
      ours: { type: "boolean" },
      "ask-again": { type: "boolean", default: false },
    },
  });
  const listed = readSearchList(
    await readFile(new URL("./side-by-side.txt", import.meta.url), "utf8"),
  );
  const only = values.only?.split(",").map((label) => label.trim());
  const unknown = only?.filter((label) => !listed.some((entry) => entry.label === label));
  if (unknown?.length) throw new Error(`--only names ${unknown.join(", ")}, not on the list`);
  const searches = only ? listed.filter(({ label }) => only.includes(label)) : listed;

  const db = getDb();
  const scryfall = savingSearch(createHttpClient(), { askAgain: values["ask-again"] });
  try {
    const ours = (text: string) => search(db, { text, area: NO_SHOP_AREA });
    if (values.ours) await runOursOnly(searches, ours, (line) => console.log(line));
    else {
      let saved = 0;
      await runSideBySide(
        searches,
        {
          ours,
          scryfall: async (query, options) => {
            const { answer, savedAt } = await scryfall(query, options);
            if (savedAt) saved += 1;
            return answer;
          },
        },
        (line) => console.log(line),
      );
      console.log(
        `Scryfall: ${searches.length - saved} sent, ${saved} answered from saved answers ` +
          "(--ask-again sends them all)",
      );
    }
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`side-by-side: ${errorMessage(error)}`);
  process.exit(1);
}

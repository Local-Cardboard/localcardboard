// Runs the test searches listed in src/tools/side-by-side.txt on the database
// DATABASE_URL names and through Scryfall's search, and prints each with our count
// beside Scryfall's (decision 67). Run it on the full card database on a day its cards,
// prices and tags were imported, so both sides count the same day's cards; the
// results and their explanations go in docs/research/search-vs-scryfall.md.
//   PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side
//   ... npm run side-by-side -- --only q01,q02     just these labels, such as one ticket's block
//   ... npm run side-by-side -- --ours > before.txt   our counts alone, no Scryfall calls
//   ... npm run side-by-side -- --ask-again           send every search to Scryfall again
//
// A search Scryfall answered since its last card file (near 10:00 or 22:00 UTC), with the
// same options, is answered from the answer saved then, as `npm run scryfall:search`
// does, and the run ends with how many were sent and how many saved. --ask-again sends
// each one, saving its new answer.
//
// --ours prints each label and our count alone, in under a minute, for a change that
// should keep every count: run it before and after the change, on the same database,
// and diff the two files. It goes with --only.
//
// It prints the run's date, then one line a search: its label, the search as listed,
// our count, Scryfall's, and ours less Scryfall's; then, indented, what our search
// ignored or found matching nothing, and Scryfall's warnings and details. Our side runs
// the search as `npm run search -- --each` does, with include:unstocked and an area
// holding no shop (--place 0,0 --miles 1), so it counts printings alone as Scryfall
// does, and with include:extras and unique: when the line gives Scryfall --extras or
// --unique. But --unique art doesn't count like for like: Scryfall's --unique art
// option shows no extras, while its word unique:art does and ours always does (decision
// 59), so a line wanting one result per artwork writes `unique:art game:paper` in the
// search instead (g14, #154). Scryfall's side is `npm run scryfall:search`'s: our
// User-Agent, paper cards only (game:paper added unless the search names game:), each
// search waiting for the machine's turn, at most one request a second to Scryfall from
// every process together (decision 139). So 100 take about two minutes, longer while
// another process sends to Scryfall. A line's search may not hold a display option
// (unique:, order:, prefer: …) unless it names game: itself, as
// `npm run scryfall:search` says. Never run in CI (decision 21).
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import { search } from "@/db/search/engine";
import { readSearchList, runOursOnly, runSideBySide } from "@/db/search/side-by-side";
import { createHttpClient } from "@/lib/http-client";
import { savingSearch } from "@/lib/scryfall/saved-answers";
import { errorMessage } from "@/lib/error-message";

// The area `npm run search -- --place 0,0 --miles 1` searches: no shop in it, so a card
// is found through its printings only.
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

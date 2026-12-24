// npm run import:prices  Load TCGplayer market prices from MTGJSON (nightly run planned).
// After checking Meta.json, skip ID and price downloads for a build no newer
// than the newest success. Keep prices omitted from a later build.
// When a card import has added printings or finishes since that success, the next run reads
// the same build again (about 35 MB), as it can hold their prices. A success settles it, even
// if the build has no price for them. After a failure the next run tries again.
// Odd rows, withheld prices and conflicting face prices share one limit of 10.
// An 11th odd record or zero TCGplayer rows fails the whole import.
// npm run import:prices -- --force          Reread even an older build. Its prices cannot
// replace newer ones, and a build dated over a day ahead fails even so.
// npm run import:prices -- --allow-missing  Override the brakes for one run only
// after a person verifies any drop in row count and any unlinked prices.
// npm run import:prices -- --check          Fetch and read without a database.
// This can report zero TCGplayer rows and misses conflicts found during saving.
import type { PriceCounts } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";
import { oddRecordsLine, printReportLines, printRunReportLine, runImportCommand } from "./command";

const client = createHttpClient();

await runImportCommand("import:prices", {
  check: async () => {
    const report = await checkPrices(client);
    const finishes = report.tcgplayerByFinish;
    console.log(`import:prices --check (nothing written)`);
    printReportLines([
      ["MTGJSON build", `${report.date} (${report.version})`],
      ["ID rows", `${report.identifierRows} (${report.withoutScryfallId} without a Scryfall ID)`],
      ["price rows", report.priceRows],
      [
        "TCGplayer rows",
        `${report.tcgplayerRows}: ${finishes.nonfoil} nonfoil, ` +
          `${finishes.foil} foil, ${finishes.etched} etched`,
      ],
      oddRecordsLine(report.oddRecords),
      ["peak memory", `${report.peakMemoryMb} MB`],
    ]);
  },
  run: (db, flags) => importPrices({ db, client, ...flags }),
  print: (result) => {
    console.log(`import:prices: ${result.status}, MTGJSON build ${result.date}`);
    if (result.status === "succeeded") printCounts(result.counts);
  },
});

function printCounts(counts: PriceCounts) {
  if (counts.readAgain) {
    printRunReportLine("read again", "for printings or finishes added since this build loaded");
  }
  printRunReportLine(
    "prices",
    `${counts.added} added, ${counts.changed} changed, ` +
      `${counts.redated} re-dated, ${counts.keptFromBefore} kept from before`,
  );
  printRunReportLine(
    "skipped",
    `${counts.notInCatalogue} not in our catalogue, ` +
      `${counts.finishNotOnPrinting} for a finish the printing doesn't have`,
  );
  printRunReportLine("odd", counts.oddRecords.length);
}

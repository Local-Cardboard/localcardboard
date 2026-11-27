// Loads TCGplayer's prices from MTGJSON onto our printings. Run nightly (M6).
//   npm run import:prices                    one import run: all or nothing, logged in
//                                            import_run with its counts and peak memory;
//                                            a failed run logs what it read so far. A night
//                                            MTGJSON hasn't rebuilt (Meta.json's date no
//                                            newer than the newest loaded) is skipped
//                                            before the ID lists and price file are
//                                            downloaded, and logged as unchanged.
//                                            Prints what it did and its peak memory
//   npm run import:prices -- --force         load even if MTGJSON's date isn't newer
//   npm run import:prices -- --allow-missing let one run past the safety brake,
//                                            after a person has checked the drop, or the
//                                            prices linked to no printing, are real
//   npm run import:prices -- --check         reads MTGJSON's files through the run's own
//                                            reader and reports what it read, a file with
//                                            no TCGplayer prices included; no database
import type { PriceCounts } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";
import { describeOdd } from "@/lib/odd-records";
import { printReportLines, printRunReportLine, runImportCommand } from "./command";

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
      [
        "odd records",
        report.oddRecords.length,
        () => {
          for (const odd of report.oddRecords) console.log(`    ${describeOdd(odd)}`);
        },
      ],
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
  for (const odd of counts.oddRecords) console.warn(`  warning: ${describeOdd(odd)}`);
}

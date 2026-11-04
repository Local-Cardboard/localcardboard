// Loads TCGplayer's prices from MTGJSON onto our printings. Run nightly (M6).
//   npm run import:prices                    one import run: all or nothing, logged in
//                                            import_run with its counts and peak memory;
//                                            a failed run logs what it read so far. A night
//                                            MTGJSON hasn't rebuilt (Meta.json's date no
//                                            newer than the newest loaded) is skipped
//                                            before downloading and logged as unchanged.
//                                            Prints what it did and its peak memory
//   npm run import:prices -- --force         load even if MTGJSON's date isn't newer
//   npm run import:prices -- --allow-missing let one run past the safety brake,
//                                            after a person has checked the drop is real
//   npm run import:prices -- --check         every step except the database
import { peakMemoryMb } from "@/db/import-run";
import type { PriceCounts } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";
import { describeOdd, type OddRecord } from "@/lib/odd-records";
import { runImportCommand } from "./command";

const client = createHttpClient();

await runImportCommand("import:prices", {
  check: async () => {
    const report = await checkPrices(client);
    const finishes = report.tcgplayerByFinish;
    console.log(`import:prices --check (nothing written)`);
    console.log(`  MTGJSON build    ${report.date} (${report.version})`);
    console.log(
      `  ID rows          ${report.identifierRows} (${report.withoutScryfallId} without a Scryfall ID)`,
    );
    console.log(`  price rows       ${report.priceRows}`);
    console.log(
      `  TCGplayer rows   ${report.tcgplayerRows}: ${finishes.nonfoil} nonfoil, ` +
        `${finishes.foil} foil, ${finishes.etched} etched`,
    );
    printOdd(report.oddRecords, "  odd records     ");
    console.log(`  peak memory      ${report.peakMemoryMb} MB`);
  },
  run: async (db, flags) => {
    const result = await importPrices({ db, client, ...flags });
    if (result.status === "failed") throw new Error(result.error);
    console.log(`import:prices: ${result.status}, MTGJSON build ${result.date}`);
    if (result.status === "succeeded") printCounts(result.counts);
    console.log(`  peak memory ${peakMemoryMb()} MB`);
  },
});

function printCounts(counts: PriceCounts) {
  console.log(
    `  prices     ${counts.added} added, ${counts.changed} changed, ` +
      `${counts.redated} re-dated, ${counts.keptFromBefore} kept from before`,
  );
  console.log(
    `  skipped    ${counts.notInCatalogue} not in our catalogue, ` +
      `${counts.finishNotOnPrinting} for a finish the printing doesn't have`,
  );
  printOdd(counts.oddRecords, "  odd        ");
  const override = counts.brakeOverridden;
  if (override) {
    console.warn(
      `  warning: --allow-missing let ${override.tcgplayerRows} TCGplayer prices through, ` +
        `against ${override.before} last time`,
    );
  }
}

function printOdd(records: OddRecord[], label: string) {
  console.log(`${label}${records.length}`);
  for (const odd of records) console.warn(`    ${describeOdd(odd)}`);
}

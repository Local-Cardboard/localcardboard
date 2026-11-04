// Loads Scryfall's printings, sets and symbols into the database. Run nightly (M6).
// Digital-only printings are read and skipped (decision 31), but every printing's
// keywords, theirs too, are kept for kw: to tell a known keyword from an unknown one,
// and each one's set and variation flag for prints, sets and is:unique to count.
// Every run, an unchanged card file's included, also replaces the types t: knows with
// Scryfall's type catalogs. Each printing's shape is checked, the WebP picture links
// (thumb, grid, display) included wherever it has pictures: up to 10 odd printings are
// skipped and listed, each kept as stored, and an 11th fails the run (decision 39).
//   npm run import:scryfall                    one import run: all or nothing, logged in
//                                              import_run with its counts and peak memory;
//                                              a failed run logs what it read so far. A
//                                              card file no newer than the newest loaded
//                                              is left undownloaded, its printings alone,
//                                              while sets, symbols and types are still
//                                              refreshed and the run is logged as
//                                              unchanged. Prints what it did and its peak
//                                              memory
//   npm run import:scryfall -- --force         load the card file anyway
//   npm run import:scryfall -- --allow-missing let one run past the safety brake,
//                                              after a person has checked the removals are real
//   npm run import:scryfall -- --check         reads Scryfall's files through the run's
//                                              own reader and reports what it read;
//                                              no database
import { peakMemoryMb } from "@/db/import-run";
import type { TableCounts } from "@/db/scryfall";
import { describeOdd } from "@/lib/odd-records";
import { describeLetThrough } from "@/lib/safety-brake";
import { createScryfallClient } from "@/lib/scryfall/client";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { runImportCommand } from "./command";

const client = createScryfallClient();

await runImportCommand("import:scryfall", {
  check: async () => {
    const report = await checkScryfall(client);
    console.log(`import:scryfall --check (nothing written)`);
    console.log(`  file           ${report.fileUri} (${report.compressedBytes} bytes)`);
    console.log(`  lines read     ${report.lines}`);
    console.log(`  kept           ${report.kept}`);
    console.log(`  digital-only   ${report.digitalSkipped} skipped`);
    console.log(`  no TCGplayer   ${report.withoutTcgplayerProductId}`);
    console.log(`  odd records    ${report.oddRecords.length}`);
    for (const odd of report.oddRecords) console.log(`    ${describeOdd(odd)}`);
    console.log(`  sets           ${report.sets} (digital-only left out)`);
    console.log(`  symbols        ${report.symbols}`);
    console.log(`  types          ${describeTypes(report.types)}`);
    console.log(
      `  sets not listed ${report.setsNotListed.length}${report.setsNotListed.length ? `: ${report.setsNotListed.join(", ")}` : ""}`,
    );
    console.log(`  peak memory    ${report.peakMemoryMb} MB`);
  },
  run: async (db, flags) => {
    const result = await importScryfall({ db, client, ...flags });
    if (result.status === "failed") throw new Error(result.error);
    const { counts } = result;
    console.log(`import:scryfall: ${result.status}, ${result.fileUri}`);
    console.log(
      `  printings  ${counts.printings ? describe(counts.printings) : "card file unchanged; left alone"}`,
    );
    console.log(`  sets       ${describe(counts.sets)}`);
    console.log(`  symbols    ${describe(counts.symbols)}`);
    console.log(`  types      ${describeTypes(counts.types)}`);
    if (counts.keywords !== undefined) console.log(`  keywords   ${counts.keywords} known to kw:`);
    if (counts.digitalKept !== undefined) {
      console.log(`  digital    ${counts.digitalKept} digital-only kept for the print counts`);
    }
    if (counts.printings) {
      console.log(
        `  ${counts.lines} lines, ${counts.digitalSkipped} digital-only skipped, ` +
          `${counts.oddRecords?.length ?? 0} odd records skipped`,
      );
    }
    for (const odd of counts.oddRecords ?? []) console.warn(`  warning: ${describeOdd(odd)}`);
    for (const share of counts.brakeOverridden ?? []) {
      console.warn(`  warning: ${describeLetThrough(share)}`);
    }
    console.log(`  peak memory ${peakMemoryMb()} MB`);
  },
});

function describe(counts: TableCounts): string {
  return (
    `${counts.added} added, ${counts.changed} changed, ` +
    `${counts.markedMissing} marked missing, ${counts.returned} came back`
  );
}

// "561 known to t: (card-types 19, supertypes 7, …)"
function describeTypes(types: Record<string, number>): string {
  const total = Object.values(types).reduce((sum, n) => sum + n, 0);
  const each = Object.entries(types).map(([name, n]) => `${name} ${n}`);
  return `${total} known to t: (${each.join(", ")})`;
}

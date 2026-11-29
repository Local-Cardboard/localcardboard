// Loads Scryfall's printings, sets and symbols into the database. Run nightly (M6).
// Digital-only printings are read and skipped (decision 31), but every printing's
// keywords, theirs too, are kept for kw: to tell a known keyword from an unknown one,
// and each one's set and variation flag for prints, sets and is:unique to count.
// Every run, an unchanged card file's included, also replaces the types t: knows with
// Scryfall's type catalogs. Each printing's shape is checked, the WebP picture links
// (thumb, grid, display) included wherever it has pictures, and so is the text it keeps,
// which Postgres must be able to store (no U+0000, no half of a surrogate pair): up to
// 10 odd printings are skipped and listed, each kept as stored, and an 11th fails the
// run (decision 39). A set, symbol or type that fails either check fails the run.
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
import type { TableCounts } from "@/db/scryfall";
import { describeOdd } from "@/lib/odd-records";
import { createHttpClient } from "@/lib/http-client";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { printReportLines, printRunReportLine, runImportCommand } from "./command";

const client = createHttpClient();

await runImportCommand("import:scryfall", {
  check: async () => {
    const report = await checkScryfall(client);
    console.log(`import:scryfall --check (nothing written)`);
    printReportLines([
      ["file", `${report.fileUri} (${report.compressedBytes} bytes)`],
      ["lines read", report.lines],
      ["kept", report.kept],
      ["repeated", `${report.repeated} lines with a printing ID read before`],
      ["digital-only", `${report.digitalSkipped} skipped`],
      ["no TCGplayer", report.withoutTcgplayerProductId],
      [
        "odd records",
        report.oddRecords.length,
        () => {
          for (const odd of report.oddRecords) console.log(`    ${describeOdd(odd)}`);
        },
      ],
      ["sets", `${report.sets} (digital-only left out)`],
      ["symbols", report.symbols],
      ["types", describeTypes(report.types)],
      [
        "sets not listed",
        `${report.setsNotListed.length}${report.setsNotListed.length ? `: ${report.setsNotListed.join(", ")}` : ""}`,
      ],
      ["peak memory", `${report.peakMemoryMb} MB`],
    ]);
  },
  run: (db, flags) => importScryfall({ db, client, ...flags }),
  print: (result) => {
    const { counts } = result;
    console.log(`import:scryfall: ${result.status}, ${result.fileUri}`);
    printRunReportLine(
      "printings",
      counts.printings ? describe(counts.printings) : "card file unchanged; left alone",
    );
    printRunReportLine("sets", describe(counts.sets));
    printRunReportLine("symbols", describe(counts.symbols));
    printRunReportLine("types", describeTypes(counts.types));
    if (counts.keywords !== undefined) {
      printRunReportLine("keywords", `${counts.keywords} known to kw:`);
    }
    if (counts.digitalKept !== undefined) {
      printRunReportLine("digital", `${counts.digitalKept} digital-only kept for the print counts`);
    }
    if (counts.printings) {
      console.log(
        `  ${counts.lines} lines, ${counts.repeated} with a printing ID read before, ` +
          `${counts.digitalSkipped} digital-only skipped, ` +
          `${counts.oddRecords?.length ?? 0} odd records skipped`,
      );
    }
    for (const odd of counts.oddRecords ?? []) console.warn(`  warning: ${describeOdd(odd)}`);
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

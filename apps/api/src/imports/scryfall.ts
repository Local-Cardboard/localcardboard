// npm run import:scryfall  Load printings, sets, symbols and types.
// Daily production runs are planned. A card file no newer than the newest success
// is skipped before download. Sets, symbols and types still refresh.
// Digital-only printings supply keywords and print counts.
// The importer checks that Postgres can store the text it keeps. When image_uris
// is present, it validates thumb, grid and display URLs without fetching images.
// Up to 10 odd printings are skipped and reported. A usable ID protects a stored
// printing. An 11th odd printing or an invalid set, symbol or type fails the run.
// npm run import:scryfall -- --force          Reread even an older card file.
// It can mark newer printings missing. A file dated over a day ahead fails even so.
// npm run import:scryfall -- --allow-missing  Override the brake for this run only
// after a person verifies the missing printings, sets or symbols.
// npm run import:scryfall -- --check          Fetch and read without a database.
import type { TableCounts } from "@/db/scryfall";
import { createHttpClient } from "@/lib/http-client";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";
import { oddRecordsLine, printReportLines, printRunReportLine, runImportCommand } from "./command";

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
      oddRecordsLine(report.oddRecords),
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
      counts.printings ? describe(counts.printings) : "card file unchanged",
    );
    if (counts.setCodesUpdated) {
      printRunReportLine(
        "set codes",
        `${counts.setCodesUpdated} printings took their set's new code`,
      );
    }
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
  },
});

function describe(counts: TableCounts): string {
  return (
    `${counts.added} added, ${counts.changed} changed, ` +
    `${counts.markedMissing} marked missing, ${counts.returned} came back`
  );
}

function describeTypes(types: Record<string, number>): string {
  const total = Object.values(types).reduce((sum, n) => sum + n, 0);
  const each = Object.entries(types).map(([name, n]) => `${name} ${n}`);
  return `${total} known to t: (${each.join(", ")})`;
}

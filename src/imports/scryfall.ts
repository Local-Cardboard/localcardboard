// Loads Scryfall's cards, sets and symbols into the database. Run nightly (M6).
//   npm run import:scryfall                    normal run; skips an unchanged card file
//   npm run import:scryfall -- --force         load the card file even if unchanged
//   npm run import:scryfall -- --allow-missing let one run past the safety brake,
//                                              after checking the removals are real
//   npm run import:scryfall -- --check         every step except the database
import { parseArgs } from "node:util";
import { connectForImport } from "@/db/client";
import { copyCards, type TableCounts } from "@/db/scryfall";
import { createScryfallClient } from "@/lib/scryfall/client";
import { checkScryfall, importScryfall } from "@/lib/scryfall/import";

const { values } = parseArgs({
  options: {
    force: { type: "boolean", default: false },
    "allow-missing": { type: "boolean", default: false },
    check: { type: "boolean", default: false },
  },
});

const client = createScryfallClient();

try {
  if (values.check) {
    const report = await checkScryfall(client);
    console.log(`import:scryfall --check (nothing written)`);
    console.log(`  file           ${report.fileUri} (${report.compressedBytes} bytes)`);
    console.log(`  lines read     ${report.lines}`);
    console.log(`  kept           ${report.kept}`);
    console.log(`  digital-only   ${report.digitalSkipped} skipped`);
    console.log(`  no TCGplayer   ${report.withoutTcgplayerId}`);
    console.log(`  bad cards      ${report.badCards.length}`);
    for (const bad of report.badCards) {
      console.log(`    line ${bad.line}${bad.id ? ` (${bad.id})` : ""}: ${bad.problem}`);
    }
    console.log(`  sets           ${report.sets} (digital-only left out)`);
    console.log(`  symbols        ${report.symbols}`);
    console.log(
      `  sets not listed ${report.setsNotListed.length}${report.setsNotListed.length ? `: ${report.setsNotListed.join(", ")}` : ""}`,
    );
    console.log(`  peak memory    ${report.peakMemoryMb} MB`);
  } else {
    const db = connectForImport();
    try {
      const result = await importScryfall({
        db,
        client,
        stageCards: copyCards(db.$client),
        force: values.force,
        allowMissing: values["allow-missing"],
      });
      const { counts } = result;
      console.log(`import:scryfall: ${result.status}, ${result.fileUri}`);
      console.log(
        `  printings  ${counts.cards ? describe(counts.cards) : "card file unchanged; left alone"}`,
      );
      console.log(`  sets       ${describe(counts.sets)}`);
      console.log(`  symbols    ${describe(counts.symbols)}`);
      if (counts.cards) {
        console.log(
          `  ${counts.lines} lines, ${counts.digitalSkipped} digital-only skipped, ` +
            `${counts.badCards?.length ?? 0} bad cards skipped`,
        );
      }
      for (const bad of counts.badCards ?? []) {
        console.warn(`  warning: line ${bad.line}${bad.id ? ` (${bad.id})` : ""}: ${bad.problem}`);
      }
      for (const override of counts.brakeOverridden ?? []) {
        console.warn(
          `  warning: --allow-missing let ${override.missing} of ${override.present} rows in ${override.table} be marked missing`,
        );
      }
    } finally {
      await db.$client.end();
    }
  }
} catch (error) {
  console.error(`import:scryfall: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

function describe(counts: TableCounts): string {
  return (
    `${counts.added} added, ${counts.changed} changed, ` +
    `${counts.markedMissing} marked missing, ${counts.returned} came back`
  );
}

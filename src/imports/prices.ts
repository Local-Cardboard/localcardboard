// Loads TCGplayer's prices from MTGJSON onto our printings. Run nightly (M6).
//   npm run import:prices                    normal run; skips a night MTGJSON hasn't rebuilt
//   npm run import:prices -- --force         load even if MTGJSON's date isn't newer
//   npm run import:prices -- --allow-missing let one run past the safety brake,
//                                            after checking the drop is real
//   npm run import:prices -- --check         every step except the database
import { parseArgs } from "node:util";
import { connectForImport } from "@/db/client";
import { copyRows } from "@/db/prices";
import { createHttpClient } from "@/lib/http-client";
import type { OddRecord } from "@/lib/mtgjson/csv";
import { checkPrices, importPrices } from "@/lib/mtgjson/import";

const { values } = parseArgs({
  options: {
    force: { type: "boolean", default: false },
    "allow-missing": { type: "boolean", default: false },
    check: { type: "boolean", default: false },
  },
});

const client = createHttpClient();

try {
  if (values.check) {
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
  } else {
    const db = connectForImport();
    try {
      const result = await importPrices({
        db,
        client,
        stageRows: copyRows(db.$client),
        force: values.force,
        allowMissing: values["allow-missing"],
      });
      const { counts } = result;
      console.log(`import:prices: ${result.status}, MTGJSON build ${result.date}`);
      if (result.status === "succeeded") {
        console.log(
          `  prices     ${counts.added} added, ${counts.changed} changed, ` +
            `${counts.redated} re-dated, ${counts.keptFromBefore} kept from before`,
        );
        console.log(
          `  skipped    ${counts.notInCatalogue} not in our catalogue, ` +
            `${counts.finishNotOnPrinting} for a finish the printing doesn't have`,
        );
        printOdd(counts.oddRecords as OddRecord[], "  odd        ");
        const override = counts.brakeOverridden as
          { tcgplayerRows: number; before: number } | undefined;
        if (override) {
          console.warn(
            `  warning: --allow-missing let ${override.tcgplayerRows} TCGplayer prices through, ` +
              `against ${override.before} last time`,
          );
        }
      }
    } finally {
      await db.$client.end();
    }
  }
} catch (error) {
  console.error(`import:prices: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

function printOdd(records: OddRecord[], label: string) {
  console.log(`${label}${records.length}`);
  for (const odd of records) console.warn(`    ${odd.file} line ${odd.line}: ${odd.problem}`);
}

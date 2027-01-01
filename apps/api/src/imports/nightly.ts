// npm run import:nightly  Run all nightly catalog imports in one process.
// Wave 1 runs Scryfall cards, tags and rulings concurrently on separate database sessions.
// Wave 2 launches MTGJSON prices (on a dedicated HTTP client) and Scryfall set symbols as soon
// as Scryfall cards settle, even if Scryfall cards failed, so independent sources still commit.
// npm run import:nightly -- --force          Reread every source even if files are unchanged or older.
// npm run import:nightly -- --allow-missing  Override removal safety brakes for this run only
// after a person verifies the missing records.
// npm run import:nightly -- --check          Fetch and read every remote source without a database.
// npm run import:nightly -- --publish        Publish searchd once after cards, prices and tags commit,
// permitting full catalog search builds when LCB_SEARCH_SOCKET and LCB_SEARCH_SNAPSHOT are set
// (off by default so lcb-search-publish.service handles the quiet-window publish).
import type { TableCounts } from "@/db/scryfall";
import {
  checkNightlyImports,
  runNightlyImports,
  type NightlyCheckDeps,
  type NightlyCheckResult,
  type NightlyImportDeps,
  type NightlyImportOptions,
  type NightlyImportResult,
} from "@/lib/nightly-import";
import { describeOdd, type OddRecord } from "@/lib/odd-records";
import { describeLetThrough, type BrakeShare } from "@/lib/safety-brake";
import { describeSymbolProblem } from "@/lib/scryfall/set-symbols";
import { TAG_KINDS } from "@/lib/scryfall/shapes";
import { TAG_FILES } from "@/lib/scryfall/tags";
import {
  oddRecordsLine,
  printReportLines,
  printRunReportLine,
  runOrchestratorCommand,
} from "./command";

function printWarnings(counts: {
  oddRecords?: readonly OddRecord[];
  brakeOverridden?: BrakeShare[];
}) {
  for (const odd of counts.oddRecords ?? []) console.warn(`  warning: ${describeOdd(odd)}`);
  for (const share of counts.brakeOverridden ?? []) {
    console.warn(`  warning: ${describeLetThrough(share)}`);
  }
}

function describeTable(counts: TableCounts): string {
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

function printNightlyRunReport(result: NightlyImportResult): void {
  const { scryfall, tags, rulings, prices, setSymbols, publish } = result;

  if (scryfall.outcome.status === "failed") {
    console.error(
      `import:nightly: scryfall failed (${scryfall.durationMs} ms): ${scryfall.outcome.error}`,
    );
  } else {
    const { status, fileUri, counts } = scryfall.outcome;
    console.log(
      `import:nightly: scryfall ${status} (${scryfall.durationMs} ms)${fileUri ? `, ${fileUri}` : ""}`,
    );
    printRunReportLine(
      "printings",
      counts.printings ? describeTable(counts.printings) : "card file unchanged",
    );
    if (counts.setCodesUpdated) {
      printRunReportLine(
        "set codes",
        `${counts.setCodesUpdated} printings took their set's new code`,
      );
    }
    printRunReportLine("sets", describeTable(counts.sets));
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
    printWarnings(counts);
  }

  for (const kind of TAG_KINDS) {
    const name = TAG_FILES[kind].name;
    const outcome = tags.outcome[kind];
    if (outcome.status === "failed") {
      console.error(`import:nightly: ${name} failed (${tags.durationMs} ms): ${outcome.error}`);
      continue;
    }
    console.log(
      `import:nightly: ${name} ${outcome.status} (${tags.durationMs} ms)` +
        `${outcome.fileUri ? `, ${outcome.fileUri}` : ""}`,
    );
    if (outcome.status === "succeeded") {
      const { counts } = outcome;
      printRunReportLine(
        "tags",
        `${counts.tags} read, ${counts.tagsAdded} added, ` +
          `${counts.tagsChanged} changed, ${counts.tagsRemoved} removed`,
      );
      printRunReportLine(
        "taggings",
        `${counts.taggings} read, ${counts.taggingsAdded} added, ` +
          `${counts.taggingsRemoved} removed`,
      );
      printRunReportLine("odd", `${counts.oddRecords.length} lines skipped`);
      printWarnings(counts);
    }
  }

  if (rulings.outcome.status === "failed") {
    console.error(
      `import:nightly: rulings failed (${rulings.durationMs} ms): ${rulings.outcome.error}`,
    );
  } else {
    const { status, fileUri, counts } = rulings.outcome;
    console.log(
      `import:nightly: rulings ${status} (${rulings.durationMs} ms)` +
        `${fileUri ? `, ${fileUri}` : ""}`,
    );
    if ("rulings" in counts) {
      printRunReportLine("rulings", `${counts.rulings} read for ${counts.cards} cards`);
      printRunReportLine(
        "cards",
        `${counts.cardsAdded} added, ${counts.cardsChanged} changed, ${counts.cardsRemoved} removed`,
      );
      printRunReportLine("odd", `${counts.oddRecords.length} lines skipped`);
      printWarnings(counts);
    }
  }

  if (prices.outcome.status === "failed") {
    console.error(
      `import:nightly: prices failed (${prices.durationMs} ms): ${prices.outcome.error}`,
    );
  } else {
    const { status, date, counts } = prices.outcome;
    console.log(
      `import:nightly: prices ${status} (${prices.durationMs} ms), MTGJSON build ${date}`,
    );
    if (status === "succeeded") {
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
      printWarnings(counts);
    }
  }

  if (setSymbols.outcome.status === "failed") {
    console.error(
      `import:nightly: set-symbols failed (${setSymbols.durationMs} ms): ${setSymbols.outcome.error}`,
    );
  } else {
    const { status, counts } = setSymbols.outcome;
    console.log(`import:nightly: set-symbols ${status} (${setSymbols.durationMs} ms)`);
    if ("wanted" in counts) {
      const { wanted, added, changed, problems, notAsked } = counts;
      printRunReportLine("symbols", `${wanted} wanted, ${added} added, ${changed} changed`);
      for (const problem of problems) console.warn(`  warning: ${describeSymbolProblem(problem)}`);
      if (problems.length > 0) {
        console.error(
          `import:nightly: set-symbols: ${problems.length} symbols not read, ` +
            `${notAsked} not asked for; see above`,
        );
      }
    }
  }

  if (publish) {
    if (publish.status === "succeeded") {
      console.log(`searchd:publish: ${JSON.stringify(publish.result)}`);
      printRunReportLine("publish", `succeeded (${publish.durationMs} ms)`);
    } else if (publish.status === "skipped") {
      printRunReportLine("publish", `skipped (${publish.reason})`);
    } else {
      console.error(
        `import:nightly: database changes committed. Search publication failed: ${publish.error}`,
      );
    }
  }

  printRunReportLine("elapsed", `${result.elapsedMs} ms`);
  printRunReportLine("peak memory", `${result.peakMemoryMb} MB`);
  if (!result.ok) {
    console.error(`import:nightly: ${result.failures.length} problem(s); see above`);
  }
}

function printNightlyCheckReport(result: NightlyCheckResult): void {
  console.log(`import:nightly --check (nothing written)`);

  if (result.scryfall.status === "failed") {
    console.error(
      `import:nightly: scryfall check failed (${result.scryfall.durationMs} ms): ${result.scryfall.error}`,
    );
  } else {
    const report = result.scryfall.report;
    console.log(`  scryfall (${result.scryfall.durationMs} ms)`);
    printReportLines([
      ["file", `${report.fileUri} (${report.compressedBytes} bytes)`],
      ["lines read", report.lines],
      ["kept", report.kept],
      ["repeated", `${report.repeated} lines with a printing ID read before`],
      ["digital-only", `${report.digitalSkipped} skipped`],
      ["no TCGplayer", report.withoutTcgplayerProductId],
      oddRecordsLine(report.oddRecords),
      ["sets", `${report.sets} (digital-only left out)`],
      ["types", describeTypes(report.types)],
      [
        "sets not listed",
        `${report.setsNotListed.length}${report.setsNotListed.length ? `: ${report.setsNotListed.join(", ")}` : ""}`,
      ],
    ]);
  }

  if (result.tags.status === "failed") {
    console.error(
      `import:nightly: tags check failed (${result.tags.durationMs} ms): ${result.tags.error}`,
    );
  } else {
    console.log(`  tags (${result.tags.durationMs} ms)`);
    for (const kind of TAG_KINDS) {
      const file = result.tags.report[kind];
      console.log(`    ${TAG_FILES[kind].name}`);
      console.log(`      file      ${file.fileUri} (${file.compressedBytes} bytes)`);
      console.log(`      tags      ${file.tags}`);
      console.log(`      taggings  ${file.taggings}`);
      console.log(`      odd       ${file.oddRecords.length}`);
      for (const odd of file.oddRecords) console.log(`        ${describeOdd(odd)}`);
    }
  }

  if (result.rulings.status === "failed") {
    console.error(
      `import:nightly: rulings check failed (${result.rulings.durationMs} ms): ${result.rulings.error}`,
    );
  } else {
    const report = result.rulings.report;
    console.log(`  rulings (${result.rulings.durationMs} ms)`);
    printReportLines([
      ["file", `${report.fileUri} (${report.compressedBytes} bytes)`],
      ["rulings", report.rulings],
      oddRecordsLine(report.oddRecords),
    ]);
  }

  if (result.prices.status === "failed") {
    console.error(
      `import:nightly: prices check failed (${result.prices.durationMs} ms): ${result.prices.error}`,
    );
  } else {
    const report = result.prices.report;
    const finishes = report.tcgplayerByFinish;
    console.log(`  prices (${result.prices.durationMs} ms)`);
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
    ]);
  }

  console.log("  set-symbols skipped in --check (reads database)");
  printRunReportLine("elapsed", `${result.elapsedMs} ms`);
  printRunReportLine("peak memory", `${result.peakMemoryMb} MB`);
  if (!result.ok) {
    console.error(`import:nightly: ${result.failures.length} check(s) failed; see above`);
  }
}

/** @internal Exported for tests. */
export async function runNightlyCli(
  argv?: readonly string[],
  overrides: { deps?: NightlyImportDeps; checkDeps?: NightlyCheckDeps } = {},
): Promise<void> {
  await runOrchestratorCommand(
    "import:nightly",
    {
      check: async () => {
        const result = await checkNightlyImports(overrides.checkDeps);
        printNightlyCheckReport(result);
        return result.ok;
      },
      run: async ({ force, allowMissing, publish }) => {
        const options: NightlyImportOptions = {
          force,
          allowMissing,
          publish,
          deps: overrides.deps,
        };
        const result = await runNightlyImports(options);
        printNightlyRunReport(result);
        return result.ok;
      },
    },
    argv,
  );
}

if (import.meta.main) {
  await runNightlyCli();
}

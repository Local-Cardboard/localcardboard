// npm run import:rulings  Load every card's rulings from Scryfall's rulings file (nightly
// run planned). It makes two requests, one for the file's address and one for the file.
// A file no newer than the newest success is skipped before download. A load removes
// rulings the file no longer has. Up to 10 odd lines are skipped and reported. An 11th fails
// the run. A card with an odd line keeps the rulings it had, or none, until a file has all its
// lines in order, so no list shows a part as if it were whole. An odd line without a readable
// oracle ID can't be matched to a card, so that card can lose the ruling.
// npm run import:rulings -- --check          Fetch and read without a database.
// npm run import:rulings -- --force          Reread even an older file. One dated over
// a day ahead fails even so.
// npm run import:rulings -- --allow-missing  Override the removal brake only after
// a person verifies the losses.
import { createHttpClient } from "@/lib/http-client";
import { checkRulings, importRulings } from "@/lib/scryfall/rulings";
import { oddRecordsLine, printReportLines, printRunReportLine, runImportCommand } from "./command";

const client = createHttpClient();

await runImportCommand("import:rulings", {
  check: async () => {
    const report = await checkRulings(client);
    console.log(`import:rulings --check (nothing written)`);
    printReportLines([
      ["file", `${report.fileUri} (${report.compressedBytes} bytes)`],
      ["rulings", report.rulings],
      oddRecordsLine(report.oddRecords),
      ["peak memory", `${report.peakMemoryMb} MB`],
    ]);
  },
  run: (db, flags) => importRulings({ db, client, ...flags }),
  print: ({ status, fileUri, counts }) => {
    console.log(`import:rulings: ${status}, ${fileUri}`);
    if (!("rulings" in counts)) return;
    const { rulings, cards, cardsAdded, cardsChanged, cardsRemoved, oddRecords } = counts;
    printRunReportLine("rulings", `${rulings} read for ${cards} cards`);
    printRunReportLine(
      "cards",
      `${cardsAdded} added, ${cardsChanged} changed, ${cardsRemoved} removed`,
    );
    printRunReportLine("odd", `${oddRecords.length} lines skipped`);
  },
});

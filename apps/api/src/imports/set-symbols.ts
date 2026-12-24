// npm run import:set-symbols  Download the set symbols we don't have yet. Run it after
// import:scryfall, which says which sets there are.
// Each symbol is one request at Scryfall's shared pace of one a second, so the first run
// takes about six minutes and later ones only as long as the new sets need.
// A symbol that can't be read is reported and asked for again next time, after those that
// haven't failed, and the run saves the others and exits 1. After ten it stops asking.
// npm run import:set-symbols -- --force  Download every symbol again, after Scryfall
// redraws one.
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { describeSymbolProblem, importSetSymbols } from "@/lib/scryfall/set-symbols";
import { printRunReportLine, runImportCommand } from "./command";

// A symbol is a few kilobytes, so a host silent for 20 seconds won't answer.
const client = createHttpClient({ allowUrl: isScryfall, scryfallTimeoutMs: 20_000 });

await runImportCommand("import:set-symbols", {
  runFromStored: (db, { force }) => importSetSymbols({ db, client, force }),
  print: ({ status, counts }) => {
    console.log(`import:set-symbols: ${status}`);
    if (!("wanted" in counts)) return;
    const { wanted, added, changed, problems, notAsked } = counts;
    printRunReportLine("symbols", `${wanted} wanted, ${added} added, ${changed} changed`);
    for (const problem of problems) console.warn(`  warning: ${describeSymbolProblem(problem)}`);
    if (problems.length > 0) {
      throw new Error(`${problems.length} symbols not read, ${notAsked} not asked for; see above`);
    }
  },
});

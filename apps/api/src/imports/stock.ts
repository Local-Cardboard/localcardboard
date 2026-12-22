// npm run import:stock -- <shop slug> <file>
// Load a complete JSON array on delivery. Preserve the file's modified time
// with cp -p. It dates the arrival.
// The run log uses stock:<slug>. All files for this shop share the import-stock
// source. Only winning lines take the file time. Omissions withdraw lines this
// source still owns, so check unexpected drops and empty lists before loading.
// Skip reading files no newer than this shop's newest success (unchanged).
// npm run import:stock -- <shop slug> <file> --force
// Recheck a skipped file. Future dates, older import-stock arrivals and different
// lines at the same time still fail. An identical replay writes zero lines.
import { importStockFile } from "@/lib/stock-import";
import { runImportCommand } from "./command";

await runImportCommand("import:stock", {
  runForShop: (db, { shop, path, force }) => importStockFile(db, shop, path, { force }),
  print: (outcome) => {
    if (outcome.status === "unchanged") {
      console.log(
        `import:stock: ${outcome.fileUri} is no newer than the last file loaded, ` +
          "so nothing changed",
      );
      return;
    }
    const { lines, written, notShown } = outcome.counts;
    console.log(`import:stock: ${written} of ${lines} stock lines written from ${outcome.fileUri}`);
    if (notShown > 0) {
      console.warn(`import:stock: written lines on printings that aren't shown: ${notShown}`);
    }
  },
});

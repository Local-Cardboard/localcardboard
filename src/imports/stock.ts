// Loads one shop's stock arrival from a JSON file. The rehearsal box runs this same command.
//   npm run import:stock -- <shop slug> <file>
//                         loads the file's stock lines as the shop's stock, in one import
//                         run logged in import_run as stock:<shop slug>. The file is a
//                         JSON array of stock lines. Its modified time is when the stock
//                         arrived, and every line it lists takes that time as last
//                         updated. A line the file leaves out is gone. A file no newer
//                         than the last one loaded for the shop changes nothing and is
//                         logged unchanged. A file modified in the future changes nothing
//                         and exits 1.
//   npm run import:stock -- <shop slug> <file> --force
//                         skips only the test against the last file loaded. A file older
//                         than the shop's latest arrival still exits 1 and changes nothing.
//                         To load a file again as a new arrival, touch it first.
// Copy a shop's file with `cp -p`: a plain copy gets a new modified time, and players then
// see that time as last updated.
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
    const { lines, written } = outcome.counts;
    console.log(`import:stock: ${written} of ${lines} stock lines written from ${outcome.fileUri}`);
  },
});

// Loads the shop file into the database. Run by hand after the shop file changes.
//   npm run import:shops           loads data/shops.json in one import run: checks the
//                                  whole file first, then loads it all or nothing,
//                                  logged in import_run with its counts and peak memory.
//                                  The file has no date, so it is always loaded. A file
//                                  that fails its check changes no shop and logs a failed
//                                  run. Prints what changed, a warning naming the shops
//                                  that lost their hours, weekly events or listing in
//                                  this run (loaded anyway, decision 132), any shop in
//                                  the database but not in the file (left as it is), and
//                                  peak memory
//   npm run import:shops -- <file> loads another shop file the same way
// It takes no flags: with no file date there is nothing to force, and no brake.
import { describeShopLosses, importShopFile } from "@/lib/shop-import";
import { runImportCommand } from "./command";

await runImportCommand("import:shops", {
  defaultFile: "data/shops.json",
  run: (db, path) => importShopFile(db, path),
  print: ({ counts, fileUri: path }) => {
    console.log(
      `import:shops: ${counts.added.length} added, ${counts.updated.length} updated, ` +
        `${counts.unchanged} unchanged, ${counts.eventsWritten} weekly events written`,
    );
    for (const slug of counts.added) console.log(`  added ${slug}`);
    for (const slug of counts.updated) console.log(`  updated ${slug}`);
    for (const warning of describeShopLosses(counts.lost)) console.warn(`  warning: ${warning}`);
    for (const slug of counts.notInFile) {
      console.warn(`  warning: ${slug} is in the database but not in ${path}; left as it is`);
    }
  },
});

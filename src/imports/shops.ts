// Loads the shop file into the database. Run by hand after the shop file changes.
//   npm run import:shops           loads data/shops.json in one import run: checks the
//                                  whole file first, then loads it all or nothing,
//                                  logged in import_run with its counts and peak memory.
//                                  The file has no date, so it is always loaded. A file
//                                  that fails its check changes no shop and logs a failed
//                                  run. Prints what changed, any shop in the database
//                                  but not in the file (left as it is), and peak memory
//   npm run import:shops -- <file> loads another shop file the same way
// It takes no flags: with no file date there is nothing to force, and no brake.
import { importShopFile } from "@/lib/shop-import";
import { runImportCommand } from "./command";

await runImportCommand("import:shops", {
  defaultFile: "data/shops.json",
  run: (db, path) => importShopFile(db, path),
  // The run's file is the shop file's path.
  print: ({ counts, fileUri: path }) => {
    console.log(
      `import:shops: ${counts.added.length} added, ${counts.updated.length} updated, ` +
        `${counts.unchanged} unchanged, ${counts.eventsWritten} weekly events written`,
    );
    for (const slug of counts.added) console.log(`  added ${slug}`);
    for (const slug of counts.updated) console.log(`  updated ${slug}`);
    for (const slug of counts.notInFile) {
      console.warn(`  warning: ${slug} is in the database but not in ${path}; left as it is`);
    }
  },
});

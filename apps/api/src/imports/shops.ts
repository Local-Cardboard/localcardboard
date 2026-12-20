// npm run import:shops            Load data/shops.json by hand after edits.
// npm run import:shops -- <file>  Use another shop file.
// No flags or date check. Validate the whole file and save it in one run.
// Omitted shops stay as they are. Check warnings after loading. Losing hours,
// weekly events or a listing does not stop the import.
import { join, relative } from "node:path";
import { describeShopLosses, importShopFile } from "@/lib/shop-import";
import { runImportCommand } from "./command";

await runImportCommand("import:shops", {
  defaultFile: relative(process.cwd(), join(import.meta.dirname, "../../data/shops.json")),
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

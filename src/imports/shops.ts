// Loads the shop file into the database. Run by hand after the shop file changes.
//   npm run import:shops           loads data/shops.json in one import run: checks the
//                                  whole file first, then loads it all or nothing,
//                                  logged in import_run with its counts and peak memory.
//                                  The file has no date, so it is always loaded. A file
//                                  that fails its check changes no shop and logs a failed
//                                  run. Prints what changed, any shop in the database
//                                  but not in the file (left as it is), and peak memory
//   npm run import:shops -- <file> loads another shop file the same way
import { connectForImport } from "@/db/client";
import { peakMemoryMb } from "@/db/import-run";
import { errorMessage } from "@/lib/error-message";
import { importShopFile } from "@/lib/shop-import";

const path = process.argv[2] ?? "data/shops.json";

try {
  const db = connectForImport();
  try {
    const outcome = await importShopFile(db, path);
    if (outcome.status === "failed") throw new Error(outcome.error);
    const summary = outcome.counts;
    console.log(
      `import:shops: ${summary.added.length} added, ${summary.updated.length} updated, ` +
        `${summary.unchanged} unchanged, ${summary.eventsWritten} weekly events written`,
    );
    for (const slug of summary.added) console.log(`  added ${slug}`);
    for (const slug of summary.updated) console.log(`  updated ${slug}`);
    for (const slug of summary.notInFile) {
      console.warn(`  warning: ${slug} is in the database but not in ${path}; left as it is`);
    }
    console.log(`  peak memory ${peakMemoryMb()} MB`);
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`import:shops: ${errorMessage(error)}`);
  process.exit(1);
}

// Loads data/shops.json (or the file given as an argument) into the database.
// Run by hand after the shop file changes.
import { readFile } from "node:fs/promises";
import { getDb } from "@/db/client";
import { loadShops } from "@/db/shops";
import { parseShopFile } from "@/lib/shop-file";

const path = process.argv[2] ?? "data/shops.json";

try {
  // Validate the whole file before touching the database.
  const entries = parseShopFile(JSON.parse(await readFile(path, "utf8")));
  const db = getDb();
  try {
    const summary = await loadShops(db, entries);
    console.log(
      `import:shops: ${summary.added.length} added, ${summary.updated.length} updated, ` +
        `${summary.unchanged} unchanged, ${summary.eventsWritten} weekly events written`,
    );
    for (const slug of summary.added) console.log(`  added ${slug}`);
    for (const slug of summary.updated) console.log(`  updated ${slug}`);
    for (const slug of summary.notInFile) {
      console.warn(`  warning: ${slug} is in the database but not in ${path}; left as it is`);
    }
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`import:shops: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

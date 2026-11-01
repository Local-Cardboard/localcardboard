// Loads Scryfall's function tags and art tags (its Oracle Tags and Art Tags files) for
// tag search. To run nightly (M6). So far a run loads only the function tags; art tags
// and skipping an unchanged file come with #114, removals and the safety brake with #113.
//   npm run import:tags                    loads the function tag file: adds new tags and
//                                          taggings, updates changed tags, all or nothing,
//                                          logs the run in import_run and prints its counts
//   npm run import:tags -- --check         finds, downloads and reads both files through
//                                          the shape check; touches no database
//   npm run import:tags -- --force         (not yet, #114) load a file even if it isn't
//                                          newer than the last loaded
//   npm run import:tags -- --allow-missing (not yet, #113) let one run past the safety
//                                          brake, after a person has checked the removals
import { copyRows } from "@/db/staging";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { checkTags, TAG_FILES, TAG_KINDS } from "@/lib/scryfall/tags";
import { runImportCommand } from "./command";

const client = createScryfallClient();

await runImportCommand("import:tags", {
  check: async () => {
    const report = await checkTags(client);
    console.log(`import:tags --check (nothing written)`);
    for (const kind of TAG_KINDS) {
      const file = report[kind];
      console.log(`  ${TAG_FILES[kind].name}`);
      console.log(`    file      ${file.fileUri} (${file.compressedBytes} bytes)`);
      console.log(`    tags      ${file.tags}`);
      console.log(`    taggings  ${file.taggings}`);
    }
    console.log(`  peak memory ${report.peakMemoryMb} MB`);
  },
  run: async (db) => {
    const kind = "function";
    const { status, fileUri, counts } = await importTagFile({
      kind,
      db,
      client,
      stageRows: copyRows(db.$client),
    });
    console.log(`import:tags: ${TAG_FILES[kind].name} ${status}, ${fileUri}`);
    console.log(
      `  tags      ${counts.tags} read, ${counts.tagsAdded} added, ${counts.tagsChanged} changed`,
    );
    console.log(`  taggings  ${counts.taggings} read, ${counts.taggingsAdded} added`);
    // maxRSS is in kilobytes.
    console.log(`  peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
  },
});

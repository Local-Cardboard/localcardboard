// Loads Scryfall's function tags and art tags (its Oracle Tags and Art Tags files) for
// tag search. To run nightly (M6). So far only --check works: loading comes with #112,
// the safety brake with #113.
//   npm run import:tags -- --check         finds, downloads and reads both files through
//                                          the shape check; touches no database
//   npm run import:tags                    (not yet, #112) normal run
//   npm run import:tags -- --force         (not yet, #112) load a file even if it isn't
//                                          newer than the last loaded
//   npm run import:tags -- --allow-missing (not yet, #113) let one run past the safety
//                                          brake, after a person has checked the removals
import { createScryfallClient } from "@/lib/scryfall/client";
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
  run: async () => {
    throw new Error("loading isn't built yet (#112); only --check works so far");
  },
});

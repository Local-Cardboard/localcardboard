// Loads Scryfall's function tags and art tags (its Oracle Tags and Art Tags files) for
// tag search. To run nightly (M6).
//   npm run import:tags                    loads the function tag file, then the art tag
//                                          file, each its own import run: all or nothing,
//                                          logged in import_run with its counts and peak
//                                          memory; a failed run logs what it read so far
//                                          and what its brake would have removed. A file
//                                          no newer than the newest of its kind loaded is
//                                          skipped before downloading and logged as
//                                          unchanged. A run adds new tags and
//                                          taggings, updates changed tags and deletes the
//                                          ones no longer in its file; its safety brake
//                                          stops it, changing nothing, when it would
//                                          remove more than 5% of that kind's stored tags
//                                          or taggings. Up to 10 odd tag lines per file
//                                          are skipped and listed, each tag kept as
//                                          stored; an 11th fails that file's run. One
//                                          file failing leaves the other file's run as
//                                          it went; the command prints both, then exits 1
//                                          naming the failed file
//   npm run import:tags -- --check         finds, downloads and reads both files through
//                                          the shape check, listing odd lines; touches no
//                                          database
//   npm run import:tags -- --force         load both files even if they aren't newer than
//                                          the newest loaded, e.g. after fixing the import
//   npm run import:tags -- --allow-missing let one run past the safety brake, after a
//                                          person has checked the removals are real. It
//                                          applies to both files, but a file already
//                                          loaded is skipped, so on a same-day rerun it
//                                          reaches only the one the brake stopped
import { peakMemoryMb } from "@/db/import-run";
import { describeOdd } from "@/lib/odd-records";
import { createScryfallClient } from "@/lib/scryfall/client";
import { importTagFiles, type TagFileOutcome } from "@/lib/scryfall/tag-import";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { checkTags, TAG_FILES } from "@/lib/scryfall/tags";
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
      console.log(`    odd       ${file.oddRecords.length}`);
      for (const odd of file.oddRecords) console.log(`      ${describeOdd(odd)}`);
    }
    console.log(`  peak memory ${report.peakMemoryMb} MB`);
  },
  run: async (db, flags) => {
    const outcomes = await importTagFiles({ db, client, ...flags });
    for (const kind of TAG_KINDS) printOutcome(kind, outcomes[kind]);
    console.log(`  peak memory ${peakMemoryMb()} MB`);

    const failed = TAG_KINDS.filter((kind) => outcomes[kind].status === "failed");
    if (failed.length > 0) {
      const names = failed.map((kind) => TAG_FILES[kind].name).join(" and ");
      throw new Error(`${names} failed; see above`);
    }
  },
});

function printOutcome(kind: TagKind, outcome: TagFileOutcome) {
  const name = TAG_FILES[kind].name;
  if (outcome.status === "failed") {
    console.error(`import:tags: ${name} failed: ${outcome.error}`);
    return;
  }
  console.log(`import:tags: ${name} ${outcome.status}, ${outcome.fileUri}`);
  if (outcome.status === "unchanged") return;
  const { counts } = outcome;
  console.log(
    `  tags      ${counts.tags} read, ${counts.tagsAdded} added, ` +
      `${counts.tagsChanged} changed, ${counts.tagsRemoved} removed`,
  );
  console.log(
    `  taggings  ${counts.taggings} read, ${counts.taggingsAdded} added, ` +
      `${counts.taggingsRemoved} removed`,
  );
  console.log(`  odd       ${counts.oddRecords.length} lines skipped`);
  for (const odd of counts.oddRecords) console.warn(`  warning: ${describeOdd(odd)}`);
  for (const override of counts.brakeOverridden ?? []) {
    console.warn(
      `  warning: --allow-missing let ${override.removed} of ${override.stored} ` +
        `${kind} ${override.table}s be removed`,
    );
  }
}

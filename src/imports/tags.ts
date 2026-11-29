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
//                                          (failing the shape check, or holding text
//                                          Postgres can't store in what a tag keeps)
//                                          are skipped and listed, each tag kept as
//                                          stored; an 11th fails that file's run. One
//                                          file failing leaves the other file's run as
//                                          it went; the command prints both, then exits 1
//                                          naming the failed file. A second HTTP 429
//                                          on the function tag file fails the art tag
//                                          file too, without asking Scryfall for
//                                          anything
//   npm run import:tags -- --check         finds, downloads and reads both files through
//                                          the run's own reader, listing odd lines;
//                                          touches no database
//   npm run import:tags -- --force         load both files even if they aren't newer than
//                                          the newest loaded, e.g. after fixing the import
//   npm run import:tags -- --allow-missing let one run past the safety brake, after a
//                                          person has checked the removals are real. It
//                                          applies to both files, but a file already
//                                          loaded is skipped, so on a same-day rerun it
//                                          reaches only the one the brake stopped
import { describeOdd } from "@/lib/odd-records";
import { createHttpClient } from "@/lib/http-client";
import { checkTags, importTagFiles, type TagFileOutcome } from "@/lib/scryfall/tag-import";
import { TAG_KINDS } from "@/lib/scryfall/shapes";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { printRunReportLine, runImportCommand } from "./command";

const client = createHttpClient();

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
    return TAG_KINDS.map((kind) => ({ name: TAG_FILES[kind].name, outcome: outcomes[kind] }));
  },
  print: printOutcome,
});

function printOutcome(outcome: Exclude<TagFileOutcome, { status: "failed" }>, name?: string) {
  console.log(`import:tags: ${name} ${outcome.status}, ${outcome.fileUri}`);
  if (outcome.status === "unchanged") return;
  const { counts } = outcome;
  printRunReportLine(
    "tags",
    `${counts.tags} read, ${counts.tagsAdded} added, ` +
      `${counts.tagsChanged} changed, ${counts.tagsRemoved} removed`,
  );
  printRunReportLine(
    "taggings",
    `${counts.taggings} read, ${counts.taggingsAdded} added, ` +
      `${counts.taggingsRemoved} removed`,
  );
  printRunReportLine("odd", `${counts.oddRecords.length} lines skipped`);
  for (const odd of counts.oddRecords) console.warn(`  warning: ${describeOdd(odd)}`);
}

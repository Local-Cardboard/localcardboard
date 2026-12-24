// npm run import:tags  Load Scryfall function tags, then art tags (nightly run planned).
// Each file commits separately. Check both results even on exit 1. A second 429
// during function tags stops the shared client before it requests art tags.
// Each kind skips a download no newer than its newest success. A load removes
// absent tags and taggings. Up to 10 odd lines per file are skipped and reported.
// A usable ID protects the stored tag and taggings. An 11th fails that file.
// npm run import:tags -- --check          Fetch and read without a database.
// npm run import:tags -- --force          Reread both files, even older ones. One
// dated over a day ahead fails even so.
// npm run import:tags -- --allow-missing  Override the removal brake only after
// a person verifies the losses. This covers both kinds. Date checks still apply
// unless forced, so check which files will load before retrying.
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
}

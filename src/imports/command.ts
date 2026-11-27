import { parseArgs } from "node:util";
import { connectForImport } from "@/db/client";
import { peakMemoryMb, type ImportFlags } from "@/db/import-run";
import type { ImportDb } from "@/db/staging";
import { errorMessage } from "@/lib/error-message";
import { describeLetThrough, type BrakeShare } from "@/lib/safety-brake";

// What the command reads of a run's outcome (a RunOutcome from the import run).
type Outcome =
  | { status: "failed"; error: string }
  | {
      status: "succeeded" | "unchanged";
      counts: { brakeOverridden?: BrakeShare[]; peakMemoryMb: number };
    };

type Done<O extends Outcome> = Exclude<O, { status: "failed" }>;

// One run's outcome, or several runs', each under the name its lines print.
type Runs<O extends Outcome> = O | { name: string; outcome: O }[];

interface Printed<O extends Outcome> {
  // Prints a run that didn't fail, `name` being the run's when the job ran several, its
  // labelled lines through printRunReportLine. Any share its brake let through and the
  // job's peak memory are printed after.
  print: (outcome: Done<O>, name?: string) => void;
}

// A nightly import: `--check` runs every step except the database; `--force` and
// `--allow-missing` go to the run.
interface NightlySteps<O extends Outcome> extends Printed<O> {
  check: () => Promise<void>;
  run: (db: ImportDb, flags: ImportFlags) => Promise<Runs<O>>;
}

// A file loaded by hand: one optional path, `defaultFile` without one, and no flags.
interface FileSteps<O extends Outcome> extends Printed<O> {
  defaultFile: string;
  run: (db: ImportDb, path: string) => Promise<Runs<O>>;
}

// A run that failed, a flag the import doesn't take, or any other error prints its
// message, the first line prefixed with `name`, and exits 1. Some messages have more
// than one line: a shop file that fails its check gives a heading, then a line for each
// problem, and a failed query gives Postgres's reason, then the query. Of several runs,
// each is printed, a failed one by name, and the job exits 1 after naming the failed
// ones.
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: NightlySteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: FileSteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: NightlySteps<O> | FileSteps<O>,
): Promise<void> {
  try {
    const runs = "defaultFile" in steps ? await runFile(steps) : await runNightly(steps);
    if (runs) report(name, runs, steps.print);
  } catch (error) {
    console.error(`${name}: ${errorMessage(error)}`);
    process.exit(1);
  }
}

type ReportLine = readonly [label: string, value: string | number, printUnder?: () => void];

// Prints a --check report's lines with every value in one column, three spaces past the
// longest label.
export function printReportLines(lines: readonly ReportLine[]): void {
  const width = Math.max(...lines.map(([label]) => label.length)) + 3;
  for (const [label, value, printUnder] of lines) {
    console.log(`  ${label.padEnd(width)}${value}`);
    printUnder?.();
  }
}

// Prints a run report's labelled line with its value in the column of the peak memory
// line that ends the report: one space past "peak memory", the longest label it has.
export function printRunReportLine(label: string, value: string | number): void {
  console.log(`  ${label.padEnd("peak memory".length)} ${value}`);
}

// The flags every nightly import takes, which its usage comment names.
export const NIGHTLY_FLAGS = {
  force: { type: "boolean", default: false },
  "allow-missing": { type: "boolean", default: false },
  check: { type: "boolean", default: false },
} as const;

async function runNightly<O extends Outcome>(steps: NightlySteps<O>) {
  const { values } = parseArgs({ options: NIGHTLY_FLAGS });
  if (values.check) {
    await steps.check();
    return undefined;
  }
  const flags = { force: values.force, allowMissing: values["allow-missing"] };
  return steps.run(connectForImport(), flags);
}

async function runFile<O extends Outcome>(steps: FileSteps<O>) {
  const { positionals } = parseArgs({ options: {}, allowPositionals: true });
  if (positionals.length > 1) throw new Error(`takes one file, not ${positionals.length}`);
  const path = positionals[0] ?? steps.defaultFile;
  return steps.run(connectForImport(), path);
}

function report<O extends Outcome>(name: string, runs: Runs<O>, print: Printed<O>["print"]) {
  const printed = (outcome: O, runName?: string): string | undefined => {
    if (outcome.status === "failed") return outcome.error;
    print(outcome as Done<O>, runName);
    for (const share of outcome.counts.brakeOverridden ?? []) {
      console.warn(`  warning: ${describeLetThrough(share)}`);
    }
    return undefined;
  };

  if (!Array.isArray(runs)) {
    const error = printed(runs);
    if (error !== undefined) throw new Error(error);
    printRunReportLine("peak memory", `${peakMemoryMb()} MB`);
    return;
  }

  const failed: string[] = [];
  for (const run of runs) {
    const error = printed(run.outcome, run.name);
    if (error === undefined) continue;
    console.error(`${name}: ${run.name} failed: ${error}`);
    failed.push(run.name);
  }
  printRunReportLine("peak memory", `${peakMemoryMb()} MB`);
  if (failed.length > 0) throw new Error(`${failed.join(" and ")} failed; see above`);
}

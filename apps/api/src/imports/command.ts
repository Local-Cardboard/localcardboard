import { parseArgs } from "node:util";
import { connectForImport } from "@/db/import-client";
import { peakMemoryMb, type ImportFlags } from "@/db/import-run";
import { publishImports } from "@/db/publish-search";
import type { ImportDb } from "@/db/staging";
import { errorMessage } from "@/lib/error-message";
import { describeOdd, type OddRecord } from "@/lib/odd-records";
import { describeLetThrough, type BrakeShare } from "@/lib/safety-brake";

type Outcome =
  | { status: "failed"; error: string }
  | {
      status: "succeeded" | "unchanged";
      counts: {
        brakeOverridden?: BrakeShare[];
        oddRecords?: readonly OddRecord[];
        peakMemoryMb: number;
      };
    };

type Done<O extends Outcome> = Exclude<O, { status: "failed" }>;

type Runs<O extends Outcome> = O | { name: string; outcome: O }[];

interface Printed<O extends Outcome> {
  print: (outcome: Done<O>, name?: string) => void;
}

interface NightlySteps<O extends Outcome> extends Printed<O> {
  check: () => Promise<void>;
  run: (db: ImportDb, flags: ImportFlags) => Promise<Runs<O>>;
}

interface FileSteps<O extends Outcome> extends Printed<O> {
  defaultFile: string;
  run: (db: ImportDb, path: string) => Promise<Runs<O>>;
}

interface ShopFile {
  shop: string;
  path: string;
  force: boolean;
}

// An import of one shop's file: a slug and a file, both required, with no default.
interface ShopFileSteps<O extends Outcome> extends Printed<O> {
  runForShop: (db: ImportDb, file: ShopFile) => Promise<Runs<O>>;
}

// An import that finds what to read in the database.
interface StoredSteps<O extends Outcome> extends Printed<O> {
  runFromStored: (db: ImportDb, flags: { force: boolean }) => Promise<Runs<O>>;
}

export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: NightlySteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: StoredSteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: FileSteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: ShopFileSteps<O>,
): Promise<void>;
export async function runImportCommand<O extends Outcome>(
  name: string,
  steps: NightlySteps<O> | FileSteps<O> | ShopFileSteps<O> | StoredSteps<O>,
): Promise<void> {
  try {
    const runs =
      "runForShop" in steps
        ? await runShopFile(steps)
        : "defaultFile" in steps
          ? await runFile(steps)
          : "runFromStored" in steps
            ? await runStored(steps)
            : await runNightly(steps);
    if (!runs) return;
    const committed = Array.isArray(runs)
      ? runs.some(({ outcome }) => outcome.status !== "failed")
      : runs.status !== "failed";
    try {
      report(name, runs, steps.print);
    } finally {
      if (committed) await publishAfterImport(name);
    }
  } catch (error) {
    console.error(`${name}: ${errorMessage(error)}`);
    process.exit(1);
  }
}

async function publishAfterImport(name: string) {
  try {
    const result = await publishImports();
    if (result) console.log(`searchd:publish: ${JSON.stringify(result)}`);
  } catch (error) {
    console.error(
      `${name}: database changes committed. Search publication failed: ${errorMessage(error)}`,
    );
    process.exitCode = 1;
  }
}

type ReportLine = readonly [label: string, value: string | number, printUnder?: () => void];

export function printReportLines(lines: readonly ReportLine[]): void {
  const width = Math.max(...lines.map(([label]) => label.length)) + 3;
  for (const [label, value, printUnder] of lines) {
    console.log(`  ${label.padEnd(width)}${value}`);
    printUnder?.();
  }
}

export function printRunReportLine(label: string, value: string | number): void {
  console.log(`  ${label.padEnd("peak memory".length)} ${value}`);
}

// A --check report's count of odd records, each listed under it.
export function oddRecordsLine(records: readonly OddRecord[]): ReportLine {
  const listEach = () => records.forEach((odd) => console.log(`    ${describeOdd(odd)}`));
  return ["odd records", records.length, listEach];
}

export const NIGHTLY_FLAGS = {
  force: { type: "boolean", default: false },
  "allow-missing": { type: "boolean", default: false },
  check: { type: "boolean", default: false },
} as const;

const ORCHESTRATOR_FLAGS = {
  ...NIGHTLY_FLAGS,
  publish: { type: "boolean", default: false },
} as const;

interface OrchestratorFlags {
  force: boolean;
  allowMissing: boolean;
  publish: boolean;
}

interface OrchestratorSteps {
  check: () => Promise<boolean>;
  run: (flags: OrchestratorFlags) => Promise<boolean>;
}

/** Runs an orchestrator command that manages its own per-lane connections and optional publish. */
export async function runOrchestratorCommand(
  name: string,
  steps: OrchestratorSteps,
  argv?: readonly string[],
): Promise<void> {
  try {
    const { values } = parseArgs({
      ...(argv !== undefined ? { args: [...argv] } : {}),
      options: ORCHESTRATOR_FLAGS,
    });
    const ok = values.check
      ? await steps.check()
      : await steps.run({
          force: values.force,
          allowMissing: values["allow-missing"],
          publish: values.publish,
        });
    if (!ok) process.exitCode = 1;
  } catch (error) {
    console.error(`${name}: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

async function runNightly<O extends Outcome>(steps: NightlySteps<O>) {
  const { values } = parseArgs({ options: NIGHTLY_FLAGS });
  if (values.check) {
    await steps.check();
    return undefined;
  }
  const flags = { force: values.force, allowMissing: values["allow-missing"] };
  return steps.run(connectForImport(), flags);
}

// A shop's file has a date, so it takes --force. It has no brake and no check yet. Set
// symbols are read by what the database lacks, so --check couldn't say which.
export const FORCE_FLAG = {
  force: { type: "boolean", default: false },
} as const;

async function runStored<O extends Outcome>(steps: StoredSteps<O>) {
  const { values } = parseArgs({ options: FORCE_FLAG });
  return steps.runFromStored(connectForImport(), { force: values.force });
}

async function runShopFile<O extends Outcome>(steps: ShopFileSteps<O>) {
  const { values, positionals } = parseArgs({ options: FORCE_FLAG, allowPositionals: true });
  const [shop, path] = positionals;
  if (positionals.length !== 2 || !shop || !path) {
    const given = positionals.length === 0 ? "nothing" : positionals.join(" ");
    throw new Error(`takes a shop's slug and one file, not: ${given}`);
  }
  return steps.runForShop(connectForImport(), { shop, path, force: values.force });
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
    const { oddRecords = [], brakeOverridden = [] } = outcome.counts;
    for (const odd of oddRecords) console.warn(`  warning: ${describeOdd(odd)}`);
    for (const share of brakeOverridden) {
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

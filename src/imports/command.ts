import { parseArgs } from "node:util";
import { connectForImport } from "@/db/client";

export interface ImportFlags {
  // Load even if the source's file looks unchanged.
  force: boolean;
  // Let one run past the safety brake, after a person has checked.
  allowMissing: boolean;
}

// What every nightly import's command line shares. `--check` runs every step
// except the database. Otherwise the job gets one database connection, closed at
// the end. Any error prints one line, prefixed with `name`, and exits 1.
export async function runImportCommand(
  name: string,
  steps: {
    check: () => Promise<void>;
    run: (db: ReturnType<typeof connectForImport>, flags: ImportFlags) => Promise<void>;
  },
): Promise<void> {
  const { values } = parseArgs({
    options: {
      force: { type: "boolean", default: false },
      "allow-missing": { type: "boolean", default: false },
      check: { type: "boolean", default: false },
    },
  });

  try {
    if (values.check) {
      await steps.check();
      return;
    }
    const db = connectForImport();
    try {
      await steps.run(db, { force: values.force, allowMissing: values["allow-missing"] });
    } finally {
      await db.$client.end();
    }
  } catch (error) {
    console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

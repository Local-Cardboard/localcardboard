import { parseArgs } from "node:util";
import { connectForImport } from "@/db/client";
import type { ImportFlags } from "@/db/import-run";
import { errorMessage } from "@/lib/error-message";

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
    console.error(`${name}: ${errorMessage(error)}`);
    process.exit(1);
  }
}

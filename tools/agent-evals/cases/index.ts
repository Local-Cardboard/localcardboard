import { globSync } from "node:fs";
import { join } from "node:path";
import type { Case } from "../types.ts";

export const cases: Case[] = [];
for (const file of globSync("*.ts", { cwd: import.meta.dirname }).toSorted()) {
  if (file === "index.ts") continue;
  try {
    // oxlint-disable-next-line local/restricted-syntax -- Every file here is a case.
    const { default: test } = (await import(join(import.meta.dirname, file))) as {
      default: Case | Case[];
    };
    cases.push(...[test].flat());
  } catch (error) {
    // One broken case doesn't stop the others.
    console.error(`cases/${file} doesn't load: ${String(error)}`);
  }
}

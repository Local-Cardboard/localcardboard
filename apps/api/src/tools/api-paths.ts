import { existsSync } from "node:fs";
import { join } from "node:path";

export const API_ROOT = join(import.meta.dirname, "../..");

// Bun can install a workspace tool locally or hoist it to the repository root.
export function apiBin(name: string) {
  const bin = join("node_modules/.bin", name);
  const local = join(API_ROOT, bin);
  return existsSync(local) ? local : join(API_ROOT, "../..", bin);
}

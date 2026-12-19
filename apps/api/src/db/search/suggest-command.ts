import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { suggest } from "./suggest";

function describe(text: string, answer: SuggestResponse): string[] {
  if (answer.mode === "syntax") return [`${JSON.stringify(text)} is search syntax: no names`];
  const { names, confident } = answer;
  const count = names.length === 1 ? "1 name" : `${names.length} names`;
  const sure = names.length === 0 ? "" : confident ? ", the first confident" : ", none confident";
  const lines = [`${JSON.stringify(text)}: ${count}${sure}`];
  names.forEach(({ name, face, tier }, place) => {
    const by = face === name ? tier : `${tier}, by ${face}`;
    lines.push(`  ${String(place + 1).padStart(2)}. ${name} (${by})`);
  });
  return lines;
}

async function main(): Promise<number> {
  const { positionals } = parseArgs({ args: commandArgs(), allowPositionals: true });
  const text = positionals.map((part) => part.trim()).join(" ");
  const db = getDb();
  try {
    console.log(describe(text, await suggest(db, text)).join("\n"));
    return 0;
  } finally {
    await db.$client.end();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`suggest: ${errorMessage(error)}`);
  process.exitCode = 1;
}

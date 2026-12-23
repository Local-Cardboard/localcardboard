import { runImport, type ImportSource, type RunOutcome, type SourceFile } from "@/db/import-run";
import {
  readWantedSymbols,
  saveSetSymbols,
  SET_SYMBOL_STAGING,
  type WantedSymbol,
} from "@/db/set-symbols";
import type { ImportDb } from "@/db/staging";
import { errorMessage } from "@/lib/error-message";
import type { HttpClient } from "@/lib/http-client";
import { isStorableText, UNSTORABLE_PROBLEM } from "@/lib/parse";

const SVG = "image/svg+xml";
const MAX_BYTES = 500_000;
// Each symbol takes a turn at Scryfall's shared pace, so stop once most are failing.
const MAX_PROBLEMS = 10;

export interface SymbolProblem {
  symbol: string;
  problem: string;
}

export const describeSymbolProblem = ({ symbol, problem }: SymbolProblem) =>
  `${symbol}: ${problem}`;

export type SetSymbolCounts = {
  wanted: number;
  added: number;
  changed: number;
  problems: SymbolProblem[];
  notAsked: number;
};

export type SetSymbolOutcome = RunOutcome<SetSymbolCounts>;

interface SetSymbolImportOptions {
  db: ImportDb;
  client: HttpClient;
  force?: boolean;
}

// Stops at the limit, so a reply that is far too large is never held whole.
async function readText(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const read = await reader.read();
    if (read.done) return new TextDecoder().decode(Buffer.concat(chunks));
    bytes += read.value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`larger than ${MAX_BYTES} bytes`);
    }
    chunks.push(read.value);
  }
}

async function fetchSvg(client: HttpClient, uri: string): Promise<string> {
  const response = await client.getResponse(uri, SVG);
  const type = response.headers.get("content-type")?.split(";")[0]!.trim();
  // The type is known before the body, so a reply of the wrong kind is never read.
  if (type !== SVG) {
    await response.body?.cancel();
    throw new Error(`sent as ${type ?? "no type"}, not ${SVG}`);
  }
  const text = response.body ? await readText(response.body) : "";
  if (!/<svg[\s>]/.test(text)) throw new Error("holds no <svg>");
  if (!isStorableText(text)) throw new Error(UNSTORABLE_PROBLEM);
  return text;
}

export function importSetSymbols({
  db,
  client,
  force = false,
}: SetSymbolImportOptions): Promise<SetSymbolOutcome> {
  let wanted = 0;
  let asked = 0;
  const problems: SymbolProblem[] = [];
  const progress = () => ({ wanted, problems, notAsked: wanted - asked });
  const source: ImportSource<SourceFile & { symbols: WantedSymbol[] }, SetSymbolCounts> = {
    name: "scryfall-set-symbols",
    staging: SET_SYMBOL_STAGING,
    find: async (_note, session) => {
      const symbols = await readWantedSymbols(session, { force });
      wanted = symbols.length;
      return { uri: "https://svgs.scryfall.io/sets/", symbols };
    },
    // Everything is downloaded before staging, so no copy stays open for minutes.
    read: async ({ symbols }, stage) => {
      const read: [name: string, svg: string][] = [];
      for (const { name, uri } of symbols) {
        if (problems.length >= MAX_PROBLEMS) break;
        asked += 1;
        try {
          if (name === null) throw new Error("not an address we know how to read");
          read.push([name, await fetchSvg(client, uri)]);
        } catch (error) {
          problems.push({ symbol: name ?? uri, problem: errorMessage(error) });
        }
      }
      if (problems.length > 0 && read.length === 0) {
        throw new Error(
          `no set symbol could be read. First problem: ${describeSymbolProblem(problems[0]!)}`,
        );
      }
      await stage(SET_SYMBOL_STAGING.symbols, read);
    },
    // Search never reads symbols, so it needs no refresh.
    save: async (tx) => ({
      counts: { ...progress(), ...(await saveSetSymbols(tx)) },
      refresh: null,
    }),
    readSoFar: progress,
  };
  return runImport(db, source);
}

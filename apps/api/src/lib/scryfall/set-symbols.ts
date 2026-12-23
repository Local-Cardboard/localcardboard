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
const MAX_CHARACTERS = 500_000;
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

async function fetchSvg(client: HttpClient, uri: string): Promise<string> {
  const response = await client.getResponse(uri, SVG);
  const type = response.headers.get("content-type")?.split(";")[0]!.trim();
  const text = await response.text();
  if (type !== SVG) throw new Error(`sent as ${type ?? "no type"}, not ${SVG}`);
  if (text.length > MAX_CHARACTERS) throw new Error(`longer than ${MAX_CHARACTERS} characters`);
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

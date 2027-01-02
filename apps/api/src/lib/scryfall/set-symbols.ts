import { sql } from "drizzle-orm";
import {
  lastProblemRuns,
  runImport,
  type ImportSource,
  type RunOutcome,
  type SourceFile,
} from "@/db/import-run";
import {
  invalidateSetSymbolCache,
  readWantedSymbols,
  saveSetSymbols,
  SET_SYMBOL_STAGING,
  type WantedSymbol,
} from "@/db/set-symbols";
import type { ImportDb } from "@/db/staging";
import { errorMessage } from "@/lib/error-message";
import type { HttpClient } from "@/lib/http-client";
import { isStorableText, UNSTORABLE_PROBLEM } from "@/lib/parse";

const SET_SYMBOL_SOURCE = "scryfall-set-symbols";
const SVG = "image/svg+xml";
const MAX_BYTES = 500_000;
// Each symbol takes a turn at Scryfall's shared pace, so stop once most are failing.
const MAX_PROBLEMS = 10;
// For the body alone. The client gives up on a host that says nothing, but not on one that
// drips, so one that drips its headers still has no limit.
const MAX_BODY_MS = 20_000;

export interface SymbolProblem {
  symbol: string;
  problem: string;
}

const symbolOf = ({ name, uri }: WantedSymbol) => name ?? uri;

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

// Stops at a limit, so a reply that is far too large or too slow is never read whole.
async function readText(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const deadline = performance.now() + MAX_BODY_MS;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const read = await reader.read();
    if (read.done) return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    bytes += read.value.byteLength;
    const problem =
      bytes > MAX_BYTES
        ? `larger than ${MAX_BYTES} bytes`
        : performance.now() > deadline && `took over ${MAX_BODY_MS / 1000} seconds`;
    if (problem) {
      await reader.cancel();
      throw new Error(problem);
    }
    chunks.push(read.value);
  }
}

// An SVG's root is <svg>, after any XML declaration, doctype and comments. A page that only
// mentions one isn't an SVG, and one cut short has no </svg> at its end.
const SVG_START =
  /^(?:\s|<!--(?:(?!-->)[^])*-->|<\?(?:(?!\?>)[^])*\?>|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>)*<svg[\s>]/;

// Read back from the end, as a pattern would try each </svg> of a reply full of them. XML
// allows spaces before the last bracket.
function endsWithSvg(text: string): boolean {
  let rest = text.trimEnd();
  while (rest.endsWith("-->")) {
    rest = rest.slice(0, Math.max(0, rest.lastIndexOf("<!--"))).trimEnd();
  }
  return /<\/svg\s*>$/.test(rest.slice(-100));
}

async function fetchSvg(client: HttpClient, uri: string): Promise<string> {
  const response = await client.getResponse(uri, SVG);
  const type = response.headers.get("content-type")?.split(";")[0]!.trim();
  // The type is known before the body, so a reply of the wrong kind is never read.
  if (type?.toLowerCase() !== SVG) {
    await response.body?.cancel();
    throw new Error(`sent as ${type || "no type"}, not ${SVG}`);
  }
  const text = response.body ? await readText(response.body) : "";
  if (!SVG_START.test(text)) throw new Error("holds no <svg>");
  if (!endsWithSvg(text)) throw new Error("is cut short");
  if (!isStorableText(text)) throw new Error(UNSTORABLE_PROBLEM);
  return text;
}

export async function importSetSymbols({
  db,
  client,
  force = false,
}: SetSymbolImportOptions): Promise<SetSymbolOutcome> {
  let wanted = 0;
  let asked = 0;
  const problems: SymbolProblem[] = [];
  const progress = () => ({ wanted, problems, notAsked: wanted - asked });
  let checkSession: () => Promise<unknown>;
  const source: ImportSource<SourceFile & { symbols: WantedSymbol[] }, SetSymbolCounts> = {
    name: SET_SYMBOL_SOURCE,
    staging: SET_SYMBOL_STAGING,
    find: async (_note, session) => {
      const problemRuns = await lastProblemRuns(session, SET_SYMBOL_SOURCE);
      const lastFailed = (each: WantedSymbol) => problemRuns.get(symbolOf(each)) ?? 0;
      // Those that failed longest ago first after the rest, so ten that never load can't keep
      // the others from ever being asked for. An address we can't read comes last of all: it
      // never loads, and Scryfall dates it anew, so the log doesn't know it again.
      const symbols = (await readWantedSymbols(session, { force })).toSorted(
        (a, b) =>
          Number(a.name === null) - Number(b.name === null) || lastFailed(a) - lastFailed(b),
      );
      wanted = symbols.length;
      checkSession = () => session.execute(sql`SELECT 1`);
      return { uri: "https://svgs.scryfall.io/sets/", symbols };
    },
    // Everything is downloaded before staging, so no copy stays open for minutes.
    read: async ({ symbols }, stage) => {
      const read: [name: string, svg: string][] = [];
      for (const symbol of symbols) {
        if (problems.length >= MAX_PROBLEMS) break;
        // The session holds the lock against a second run. Without it, ask for nothing more.
        await checkSession();
        const { name, uri } = symbol;
        asked += 1;
        try {
          if (name === null) throw new Error("not an address we know how to read");
          read.push([name, await fetchSvg(client, uri)]);
        } catch (error) {
          problems.push({ symbol: symbolOf(symbol), problem: errorMessage(error) });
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
  const outcome = await runImport(db, source);
  // Invalidate after runImport's transaction has committed so concurrent readers cannot
  // populate the new cache generation with pre-commit SVGs. Also invalidate on failure in
  // case a connection dropped right after Postgres committed.
  if (
    outcome.status === "succeeded"
      ? outcome.counts.added > 0 || outcome.counts.changed > 0
      : outcome.status === "failed"
  ) {
    invalidateSetSymbolCache();
  }
  return outcome;
}

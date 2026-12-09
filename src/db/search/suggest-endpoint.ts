import { isTimedOut, readsBefore, type Db } from "@/db/query";
import { readSearch } from "@/lib/search/reader";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { suggest, suggestFromDaemon } from "./suggest";

const TIME_LIMIT_MS = 200;
// The suggest statement takes a few milliseconds, and compiling it with LLVM a second.
const NO_JIT = { setting: { name: "jit", value: "off" } };
const KEPT_AN_HOUR = "public, max-age=3600";

const answer = (body: SuggestResponse, caching: string) =>
  Response.json(body, { headers: { "Cache-Control": caching } });

export async function answerSuggest(db: Db, request: Request): Promise<Response> {
  const text = new URL(request.url).searchParams.get("q") ?? "";
  const noNames: SuggestResponse = { mode: "name", query: text, names: [], confident: false };
  if (!readSearch(text).ok) return answer(noNames, KEPT_AN_HOUR);
  const deadline = performance.now() + TIME_LIMIT_MS;
  const read = readsBefore(db, deadline);
  try {
    const names =
      (await suggestFromDaemon(db, text, deadline)) ??
      (await read((tx) => suggest(tx, text), NO_JIT));
    return answer(names, KEPT_AN_HOUR);
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    return answer(noNames, "no-store");
  }
}

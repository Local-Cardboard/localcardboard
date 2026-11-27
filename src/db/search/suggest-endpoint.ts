import { isTimedOut, readsBefore, type Db } from "@/db/query";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { suggest } from "./suggest";

const TIME_LIMIT_MS = 200;
const KEPT_AN_HOUR = "public, max-age=3600";

export async function answerSuggest(db: Db, request: Request): Promise<Response> {
  const text = new URL(request.url).searchParams.get("q") ?? "";
  const read = readsBefore(db, performance.now() + TIME_LIMIT_MS);
  try {
    const answer = await read((tx) => suggest(tx, text));
    return Response.json(answer, { headers: { "Cache-Control": KEPT_AN_HOUR } });
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    const late: SuggestResponse = { mode: "name", query: text, names: [], confident: false };
    return Response.json(late, { headers: { "Cache-Control": "no-store" } });
  }
}

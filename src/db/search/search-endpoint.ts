import type { Db } from "@/db/query";
import { readArea } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import type { Answer } from "@/lib/request-log";
import { searchWithTimeLimit, TIME_LIMIT_MS, type SearchRequest } from "./engine";

const MOST_CARDS_A_PAGE = 175;

const answer = (status: number, body: object, late: boolean): Answer => ({
  response: Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  }),
  late,
});

export async function answerSearch(
  db: Db,
  request: Request,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<Answer> {
  const asked = readRequest(new URL(request.url).searchParams);
  if (typeof asked === "string") return answer(400, { error: asked }, false);
  const found = await searchWithTimeLimit(db, asked, timeLimitMs);
  return answer(200, found, !found.ok && found.refusal === "timed-out");
}

// The search the address asks for, or what is wrong with the address.
function readRequest(params: URLSearchParams): SearchRequest | string {
  const given = (name: string) => params.get(name) ?? undefined;
  try {
    return {
      text: given("q") ?? "",
      page: wholeNumber("page", given("page")),
      pageSize: wholeNumber("pageSize", given("pageSize"), MOST_CARDS_A_PAGE),
      area: readArea(given("place"), given("miles"), ""),
    };
  } catch (error) {
    return errorMessage(error);
  }
}

function wholeNumber(name: string, typed: string | undefined, most = Number.MAX_SAFE_INTEGER) {
  if (typed === undefined) return undefined;
  const number = Number(typed);
  if (/^\d+$/.test(typed) && number >= 1 && number <= most) return number;
  const range = most === Number.MAX_SAFE_INTEGER ? "from 1" : `from 1 to ${most}`;
  throw new RangeError(`${name} takes a whole number ${range}, not ${typed}`);
}

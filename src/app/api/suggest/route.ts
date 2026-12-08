import { getSuggestDb } from "@/db/client";
import { answerSuggest } from "@/db/search/suggest-endpoint";

export function GET(request: Request): Promise<Response> {
  return answerSuggest(getSuggestDb(), request);
}

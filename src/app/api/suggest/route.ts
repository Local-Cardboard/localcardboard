import { getSuggestDb } from "@/db/client";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { logged } from "@/lib/request-log";

export const GET = logged("/api/suggest", (request) => answerSuggest(getSuggestDb(), request));

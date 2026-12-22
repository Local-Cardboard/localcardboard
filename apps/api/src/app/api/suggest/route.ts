import { getDb } from "@/db/client";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

/** Suggests card names for the text in `q` as a player types. */
export const GET = logged("/api/suggest", (request) =>
  answerOrRefuse(() => answerSuggest(getDb("suggest"), request)),
);

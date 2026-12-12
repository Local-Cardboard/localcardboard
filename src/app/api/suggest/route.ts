import { getDb } from "@/db/client";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { logged } from "@/lib/request-log";
import { daemonFailure } from "../daemon-failure";

export const GET = logged("/api/suggest", (request) =>
  answerSuggest(getDb("suggest"), request).catch(daemonFailure),
);

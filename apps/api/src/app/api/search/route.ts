import { getDb } from "@/db/client";
import { answerSearch } from "@/db/search/search-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

/** Searches for cards and reports which shops have them. */
export const GET = logged("/api/search", (request) =>
  answerOrRefuse(() => answerSearch(getDb("search"), request)),
);

import { getDb } from "@/db/client";
import { answerSearch } from "@/db/search/search-endpoint";
import { logged } from "@/lib/request-log";

export const GET = logged("/api/search", (request) => answerSearch(getDb("search"), request));

import { getDb } from "@/db/client";
import { answerGo } from "@/db/go-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

/** Redirects a player to a shop's website and counts the click. */
export const GET = logged("/api/go", (request) =>
  answerOrRefuse(async () => answerGo(getDb(), request), "Shop links are unavailable"),
);
/** Returns the same redirect as GET without counting a click. */
export const HEAD = GET;

import { getDb } from "@/db/client";
import { answerShops } from "@/db/shops-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

/**
 * Lists shops with their hours and events. The clock is read once per request, so every shop is
 * judged open or closed at the same moment.
 */
export const GET = logged("/api/shops", (request) =>
  answerOrRefuse(
    () => answerShops(getDb("shops"), request, new Date()),
    "The shop list is unavailable",
  ),
);

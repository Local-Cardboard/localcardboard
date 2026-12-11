import { getDb } from "@/db/client";
import { answerShops } from "@/db/shops-endpoint";
import { logged } from "@/lib/request-log";

// The clock is read once per request, so every shop is judged at the same moment.
export const GET = logged("/api/shops", (request) =>
  answerShops(getDb("shops"), request, new Date()),
);

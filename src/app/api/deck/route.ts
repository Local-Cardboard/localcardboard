import { getDb } from "@/db/client";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { logged } from "@/lib/request-log";

export const POST = logged("/api/deck", (request) => answerDeck(getDb("deck"), request));

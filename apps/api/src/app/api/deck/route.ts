import { getDb } from "@/db/client";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

/** Checks which shops have the cards in a pasted deck list or a Moxfield deck. */
export const POST = logged("/api/deck", (request) =>
  answerOrRefuse(() => answerDeck(getDb, request), "Deck checks are unavailable"),
);

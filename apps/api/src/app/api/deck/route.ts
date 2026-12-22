import { getDb } from "@/db/client";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

export const POST = logged("/api/deck", (request) =>
  answerOrRefuse(() => answerDeck(getDb, request), "Deck checks are unavailable"),
);

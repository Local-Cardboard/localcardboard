import { answerCardPrintings } from "@/db/card-endpoint";
import { getDb } from "@/db/client";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../../../daemon-failure";

/** Returns a page of a card's printings without repeating card details, rulings or shop copies. */
export const GET = logged(
  "/api/cards",
  async (request, { params }: RouteContext<"/api/cards/[cardKey]/printings">) =>
    answerOrRefuse(
      async () => answerCardPrintings(getDb("cards"), request, await params),
      "Card details are unavailable",
    ),
);

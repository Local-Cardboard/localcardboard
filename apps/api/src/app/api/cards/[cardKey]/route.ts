import { answerCard } from "@/db/card-endpoint";
import { getDb } from "@/db/client";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../../daemon-failure";

export const GET = logged(
  "/api/cards",
  async (request, { params }: RouteContext<"/api/cards/[cardKey]">) =>
    answerOrRefuse(
      async () => answerCard(getDb("cards"), request, await params),
      "Card details are unavailable",
    ),
);

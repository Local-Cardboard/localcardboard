import { answerCard } from "@/db/card-endpoint";
import { getDb } from "@/db/client";
import { logged } from "@/lib/request-log";

export const GET = logged(
  "/api/cards",
  async (request, { params }: RouteContext<"/api/cards/[cardKey]">) =>
    answerCard(getDb("cards"), request, await params),
);

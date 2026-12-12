import { answerCard } from "@/db/card-endpoint";
import { getDb } from "@/db/client";
import { logged } from "@/lib/request-log";

export const GET = logged(
  "/api/printings",
  async (request, { params }: RouteContext<"/api/printings/[printingId]">) =>
    answerCard(getDb("cards"), request, await params),
);

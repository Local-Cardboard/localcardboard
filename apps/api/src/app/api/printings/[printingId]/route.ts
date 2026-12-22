import { answerCard } from "@/db/card-endpoint";
import { getDb } from "@/db/client";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../../daemon-failure";

/** Returns one printing and its card. */
export const GET = logged(
  "/api/printings",
  async (request, { params }: RouteContext<"/api/printings/[printingId]">) =>
    answerOrRefuse(
      async () => answerCard(getDb("cards"), request, await params),
      "Card details are unavailable",
    ),
);

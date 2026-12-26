import { getDb } from "@/db/client";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../../daemon-failure";

/** Returns our copy of a set's symbol. Pages keep it, so it shares the shop list's connection. */
export const GET = logged(
  "/api/set-symbols",
  async (request, { params }: RouteContext<"/api/set-symbols/[file]">) =>
    answerOrRefuse(
      async () => answerSetSymbol(getDb("shops"), request, (await params).file),
      "Set symbols are unavailable",
    ),
);

export const HEAD = GET;

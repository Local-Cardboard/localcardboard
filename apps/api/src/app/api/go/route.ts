import { getDb } from "@/db/client";
import { answerGo } from "@/db/go-endpoint";
import { logged } from "@/lib/request-log";
import { answerOrRefuse } from "../daemon-failure";

export const GET = logged("/api/go", (request) =>
  answerOrRefuse(async () => answerGo(getDb(), request), "Shop links are unavailable"),
);
export const HEAD = GET;

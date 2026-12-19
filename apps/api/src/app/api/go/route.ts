import { getDb } from "@/db/client";
import { answerGo } from "@/db/go-endpoint";
import { logged } from "@/lib/request-log";

export const GET = logged("/api/go", (request) => answerGo(getDb(), request));
export const HEAD = GET;

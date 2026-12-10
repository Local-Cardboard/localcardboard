import { getDb } from "@/db/client";
import { answerShops } from "@/db/shops-endpoint";
import { logged } from "@/lib/request-log";

export const GET = logged("/api/shops", (request) => answerShops(getDb(), request));

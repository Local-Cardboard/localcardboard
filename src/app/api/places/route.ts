import { answerPlaces } from "@/lib/places-endpoint";
import { logged } from "@/lib/request-log";

export const POST = logged("/api/places", answerPlaces);

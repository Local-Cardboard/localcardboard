import { answerPlaces } from "@/lib/places-endpoint";
import { logged } from "@/lib/request-log";

/** Looks up a city or ZIP code. The text is sent in the body so it stays out of URLs. */
export const POST = logged("/api/places", answerPlaces);

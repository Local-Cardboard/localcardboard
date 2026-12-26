import { placesRequest, type PlacesResponse } from "./contract";
import { getPhotonUrl, InvalidSetting } from "./env";
import { readJsonBody } from "./json-body";
import { findPlaces } from "./photon";
import { clientLeft, refuse, refuseTooLarge } from "./refusal";
import type { Answer } from "./request-log";

// The errors can name the address asked, which holds what the player typed. Log only a code.
function reasonFor(error: unknown): string {
  if (error instanceof InvalidSetting) return error.message;
  if (!(error instanceof Error)) return "unknown error";
  if (/^HTTP \d{3}$/.test(error.message)) return error.message;
  const { cause } = error;
  return cause instanceof Error && "code" in cause ? String(cause.code) : error.name;
}

function unavailable(reason: string, late = false): Answer {
  console.error(`Place lookup is unavailable: ${reason}`);
  const message = "Can't look up places right now. Try again later.";
  return { ...refuse({ refusal: "unavailable", message }), late };
}

export async function answerPlaces(request: Request): Promise<Answer> {
  const input = await readJsonBody(request, 4096);
  if (input.kind === "too-large") return refuseTooLarge("Send at most 4096 bytes.", input);
  const asked = placesRequest.safeParse(input.kind === "json" ? input.value : undefined);
  if (!asked.success || new URL(request.url).search)
    return refuse({ refusal: "bad-request", message: "Send only q as text in the JSON body." });
  const text = asked.data.q;
  if (
    text.length > 100 ||
    text.includes("\u0000") ||
    text.includes("\uFFFD") ||
    !/\p{L}|^[0-9]{1,5}$/u.test(text.trim())
  ) {
    return refuse({
      refusal: "unreadable-place",
      message: "Enter a city or ZIP code in 100 characters or fewer.",
    });
  }
  if (request.signal.aborted) return clientLeft();
  try {
    const photon = getPhotonUrl();
    if (!photon) return unavailable("LCB_PHOTON_URL is missing");
    const body: PlacesResponse = {
      ok: true,
      places: await findPlaces(photon, text, request.signal),
    };
    return {
      response: Response.json(body, { headers: { "Cache-Control": "no-store" } }),
      late: false,
    };
  } catch (error) {
    if (request.signal.aborted) return clientLeft();
    return unavailable(
      reasonFor(error),
      error instanceof DOMException && error.name === "TimeoutError",
    );
  }
}

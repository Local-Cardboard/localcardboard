// Throwaway (prototype only): returns a card's shown printings, artists, set symbols,
// and counted-shop stock within the chosen Tulsa search distance.
import { loadCardPrintings, parseDistance } from "../load-printings";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const face = url.searchParams.get("face") ?? "";
  const distance = parseDistance(url.searchParams.get("distance"));
  const data = await loadCardPrintings(key, face, distance);
  return Response.json(data, { headers });
}

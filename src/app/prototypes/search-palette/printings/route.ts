// Throwaway (prototype only): returns a card's shown printings, set symbols, artists,
// and counted-shop stock within the chosen search area.
import { loadPalettePrintings, parsePaletteDistance } from "../load-printings";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const key = url.searchParams.get("key") ?? "";
  const face = url.searchParams.get("face") ?? "";
  const distance = parsePaletteDistance(url.searchParams.get("distance"));
  const data = await loadPalettePrintings(key, face, distance);
  return Response.json(data, { headers });
}

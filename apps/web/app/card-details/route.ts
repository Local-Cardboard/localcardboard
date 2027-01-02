import type { NextRequest } from "next/server";
import { loadCard, loadCardPrintings } from "./load";

/** The card modal's data. The browser asks here, so the player API's address stays on the server. */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const get = (name: string) => searchParams.get(name) ?? undefined;
  const origin = get("mode") === "mock" ? undefined : process.env.API_BASE_URL?.trim();
  const reply =
    get("printingsOnly") === "1"
      ? await loadCardPrintings(
          {
            card: get("card") ?? "",
            cursor: get("cursor"),
            size: get("size"),
          },
          origin || undefined,
          request.signal,
        )
      : await loadCard(
          {
            card: get("card") ?? "",
            printing: get("printing"),
            cursor: get("cursor"),
            size: get("size"),
          },
          origin || undefined,
          request.signal,
        );
  return Response.json(reply, { headers: { "Cache-Control": "no-store" } });
}

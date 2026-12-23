import type { NextRequest } from "next/server";
import { loadContacts } from "./load";

export async function GET(request: NextRequest) {
  const mock = request.nextUrl.searchParams.get("mode") === "mock";
  const origin = mock ? undefined : process.env.API_BASE_URL?.trim();
  return Response.json(await loadContacts(origin || undefined), {
    headers: { "Cache-Control": "no-store" },
  });
}

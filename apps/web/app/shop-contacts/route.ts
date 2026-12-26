import type { NextRequest } from "next/server";
import { contactsMaxAge, loadContacts } from "./load";

export async function GET(request: NextRequest) {
  const mock = request.nextUrl.searchParams.get("mode") === "mock";
  const origin = mock ? undefined : process.env.API_BASE_URL?.trim() || undefined;
  const contacts = await loadContacts(origin);
  const maxAge = Object.keys(contacts).length > 0 ? contactsMaxAge(origin) : 0;
  return Response.json(contacts, {
    headers: { "Cache-Control": maxAge > 0 ? `private, max-age=${maxAge}` : "no-store" },
  });
}

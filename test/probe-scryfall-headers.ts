import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import "./fake-downloads";

const cases: Record<string, string>[] = [
  { Accept: "text/html\u007f" },
  { "Bad Name": "value" },
  { Accept: "text/\u0080\u00ff;\tq=0.9" },
  { "Accept-Encoding": "\u007f" },
];

for (const headers of cases) {
  const send = await scryfallTransport
    .open("https://api.scryfall.com/symbology", headers)
    .catch((error: unknown) => {
      if (!(error instanceof Error && "code" in error)) throw error;
      console.log(`refused ${String(error.code)}`);
    });
  if (send) console.log(`answered ${(await send()).status}`);
}

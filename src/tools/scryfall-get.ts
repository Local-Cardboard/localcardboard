// Prints one page or API answer from Scryfall, to check a fact on scryfall.com or in its
// API. Use this instead of curl: it sends our User-Agent and an Accept header, and waits
// for the machine's turn, at most one request a second to Scryfall from every process on
// this machine together (decision 139).
//   npm run scryfall:get -- https://api.scryfall.com/catalog/keyword-abilities
//   npm run scryfall:get -- https://scryfall.com/docs/api/rate-limits
//   npm run scryfall:get -- --accept text/html https://scryfall.com/docs/syntax
// The Accept header asks for JSON first, as the API wants, unless --accept names another.
// One that no header can hold, such as one with a line break, is refused before its turn.
// What a search answers comes from npm run scryfall:search, which reads it for you.
import { parseArgs } from "node:util";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";

// node:http, which sends the request, refuses a header holding anything but tab,
// printable ASCII and U+0080 to U+00FF, such as a line break. The client would count
// that a failed try, and wait and try again three times.
const UNSENDABLE = /[^\t\x20-\x7e\x80-\xff]/;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { accept: { type: "string", default: "application/json;q=0.9,*/*;q=0.8" } },
  });
  const [url, ...more] = positionals;
  if (!url || more.length > 0) throw new Error("give one Scryfall address");
  if (!isScryfall(url)) throw new Error(`${url} isn't one of Scryfall's addresses`);
  const unsendable = UNSENDABLE.exec(values.accept);
  if (unsendable) {
    const code = values.accept.codePointAt(unsendable.index)!.toString(16).toUpperCase();
    throw new Error(
      `--accept ${JSON.stringify(values.accept)} can't be sent as an Accept header: ` +
        `it holds U+${code.padStart(4, "0")}`,
    );
  }
  const response = await createHttpClient().getResponse(url, values.accept, [404]);
  if (response.ok) {
    process.stdout.write(await response.text());
  } else {
    console.error(`scryfall:get: ${url}: HTTP ${response.status}`);
    const body = await response.text();
    if (body) console.error(body);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`scryfall:get: ${errorMessage(error)}`);
  process.exit(1);
}

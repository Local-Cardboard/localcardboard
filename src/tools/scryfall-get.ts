import { parseArgs } from "node:util";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";

// node:http, which sends the request, refuses a header holding anything but tab,
// printable ASCII and U+0080 to U+00FF. Name the bad character in the command's error.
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

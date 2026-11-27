// A process of its own for test/scryfall-pace.test.ts: takes `count` turns in the folder
// named first on its command line, on the machine's real clock, and prints the time of
// each call on that clock, in whole milliseconds as the pace reads it.
import { createScryfallPace } from "@/lib/http-client/scryfall-pace";

const [dir, count] = process.argv.slice(2);
const pace = createScryfallPace({ dir: dir! });
for (let turn = 0; turn < Number(count); turn++) {
  await pace.send(async () => console.log(String(process.hrtime.bigint() / 1_000_000n)));
}

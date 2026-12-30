// One run of the real sender in a process of its own, for the rehearsals in
// stock-alert-rehearsal.test.ts. The address comes on stdin, so no command line holds it.
//   tsx test/stock-alert-sender-child.ts <folder> <now>
import { text } from "node:stream/consumers";
import { sendStockAlerts } from "@/tools/send-stock-alerts";

const [directory, now] = process.argv.slice(2);
const url = await text(process.stdin);
// A rehearsal may only ever reach the stand-in receiver on this machine.
if (URL.parse(url)?.hostname !== "127.0.0.1" || !directory || !now)
  throw new Error("The rehearsal's sender needs a folder, a time and a 127.0.0.1 address");

const good = await sendStockAlerts({
  directory,
  url,
  now: new Date(now),
  send: (address, init) => {
    if (address !== url || init?.redirect !== "manual") {
      console.error("The sender left the rehearsal's receiver");
      process.exit(3);
    }
    return fetch(address, init);
  },
});
process.exitCode = good ? 0 : 1;

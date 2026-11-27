// A process of its own for test/scryfall-transport.test.ts: sends one request to a
// stand-in server in this process, in a turn of the pace its command line names, "failing"
// or a real one in the folder named after "real", and prints how it went. The stand-in
// keeps no process running, so only the client's connection can.
import { once } from "node:events";
import { createServer } from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { createHttpClient } from "@/lib/http-client";
import { createScryfallPace, type ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { selfSigned } from "./self-signed";

const [kind, dir] = process.argv.slice(2);
const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
let connections = 0;
const server = createServer({ key, cert }, (_request, response) => response.end("{}"));
server.on("connection", (socket: Socket) => {
  connections++;
  socket.unref();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
server.unref();

const failing: ScryfallPace = {
  send: () => Promise.reject(new Error("the pace failed")),
  pause: async () => {},
};
const client = createHttpClient({
  scryfallStandIn: { port: (server.address() as AddressInfo).port, ca: cert },
  scryfallPace: kind === "real" ? createScryfallPace({ dir: dir! }) : failing,
});
const outcome = await client.getJson("https://api.scryfall.com/sets").then(
  () => "answered",
  (error: Error) => error.message,
);
console.log(`${connections} connection; ${outcome}`);

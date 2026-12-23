// A stand-in alert receiver for the rehearsal box. It reads its own address from LCB_ALERT_URL,
// records each notice sent there and answers as its mode file says:
//   ok (or no file), a status such as 500, or slow (never answers)
//   node alert-receiver.mjs <folder for mode and received.jsonl>
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const folder = process.argv[2];
// Keep an address that can't be read out of the error. At the real receiver its path is a secret.
const address = URL.parse(process.env.LCB_ALERT_URL ?? "");
if (address?.hostname !== "127.0.0.1") throw new Error("LCB_ALERT_URL needs a 127.0.0.1 address");
const modeFile = join(folder, "mode");

createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const known = request.method === "POST" && request.url === address.pathname;
  const asked = existsSync(modeFile) ? readFileSync(modeFile, "utf8").trim() : "ok";
  const answer = known ? asked : "404";
  // The path is a secret, as it would be at the real receiver, so it is never recorded.
  const line = { at: new Date().toISOString(), answer, notice: known ? JSON.parse(body) : null };
  appendFileSync(join(folder, "received.jsonl"), JSON.stringify(line) + "\n");
  if (answer !== "slow") response.writeHead(answer === "ok" ? 200 : Number(answer)).end();
}).listen(Number(address.port), address.hostname);

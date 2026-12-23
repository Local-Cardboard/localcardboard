// Does the site still answer a deck check sent on a connection that has been idle for a while?
// Cloudflare Tunnel reuses such connections and does not resend a POST that fails on one.
// This client never opens a second connection, so a site that closed the first one shows here.
//   deploy/check/box.sh probe deploy/check/idle-post.mjs <site> <idle seconds...>
import { request } from "node:http";
import { connect } from "node:net";

const [site, ...gaps] = process.argv.slice(2);
if (!site || gaps.length === 0 || gaps.some((gap) => !(Number(gap) > 0))) {
  console.error("Usage: idle-post.mjs <site> <idle seconds...>");
  process.exit(1);
}
const { hostname, port } = new URL(site);

// Each list differs, so the site cannot share one check between them.
function checkDeck(socket, copies) {
  const body = JSON.stringify({
    list: `${copies} Lightning Bolt`,
    area: { place: { lat: 36.154, lng: -95.9928 }, miles: 30 },
  });
  return new Promise((resolve, reject) => {
    const lost = () => reject(new Error("connection closed"));
    if (socket.destroyed) return lost();
    socket.once("close", lost);
    const post = request(`${site}/api/deck`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Connection: "keep-alive",
      },
      createConnection: () => socket,
    });
    post.on("error", reject);
    post.on("response", async (response) => {
      try {
        const reply = JSON.parse(Buffer.concat(await response.toArray()).toString());
        socket.off("close", lost);
        resolve({ status: response.statusCode, ok: reply.ok });
      } catch (error) {
        reject(error);
      }
    });
    post.end(body);
  });
}

const connections = [];
for (const [i, gap] of gaps.entries()) {
  const socket = connect({ host: hostname, port });
  socket.on("error", () => {});
  const first = await checkDeck(socket, i * 2 + 1);
  if (!first.ok) throw new Error(`the first deck check was refused: ${JSON.stringify(first)}`);
  connections.push({ socket, gap: Number(gap), copies: i * 2 + 2, idleFrom: performance.now() });
}
const results = await Promise.all(
  connections.map(async ({ socket, gap, copies, idleFrom }) => {
    let closedAfter;
    socket.on("close", () => {
      closedAfter = +((performance.now() - idleFrom) / 1000).toFixed(1);
    });
    await new Promise((resolve) => setTimeout(resolve, gap * 1000));
    const closed = closedAfter;
    const second = await checkDeck(socket, copies).catch((error) => ({
      lost: error.code ?? error.message,
    }));
    socket.destroy();
    return { idleSeconds: gap, ...(closed && { siteClosedAfter: closed }), ...second };
  }),
);
for (const result of results) console.log(JSON.stringify(result));
if (results.some((result) => !result.ok)) process.exitCode = 1;

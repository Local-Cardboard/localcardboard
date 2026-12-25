import { spawn } from "node:child_process";
import { once } from "node:events";
import { Agent, get } from "node:http";
import { setTimeout } from "node:timers/promises";
import { expect, it } from "vitest";

// More than the sockets between a server and a client that isn't reading will hold.
const LARGE = 50_000_000;

// A server that stops as Next.js does, but only if told to handle SIGTERM. It replies once
// stopping, so SIGTERM always finds the request in progress.
const site = (handlesStop: boolean) => `
  import { createServer } from "node:http";
  import { closeConnectionsWhenStopping } from ${JSON.stringify(new URL("../src/lib/close-when-stopping.ts", import.meta.url).href)};
  const server = createServer({ keepAliveTimeout: 120_000 }, (request, response) => {
    const reply = request.url === "/large" ? Buffer.alloc(${LARGE}) : "answered";
    process.once("SIGTERM", () => setImmediate(() => {
      response.end(reply);
      setImmediate(() => process.send({ unsent: response.socket?.writableLength }));
    }));
    process.send("asked");
  });
  if (${handlesStop}) process.on("SIGTERM", () => server.close(() => process.exit(143)));
  closeConnectionsWhenStopping();
  server.listen(0, "127.0.0.1", () => process.send(server.address().port));
`;

function start(handlesStop: boolean) {
  return spawn(process.execPath, ["--input-type=module", "-e", site(handlesStop)], {
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
}

// Without the hook, the kept connection holds the site open for two minutes.
it("answers a request in progress, then stops at once", async () => {
  const child = start(true);
  const agent = new Agent({ keepAlive: true });
  try {
    const [port] = await once(child, "message");
    const reply = once(get({ host: "127.0.0.1", port, agent }), "response");
    await once(child, "message");
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    const [response] = await reply;
    expect(Buffer.concat(await response.toArray()).toString()).toBe("answered");
    expect(await exit).toEqual([143, null]);
  } finally {
    agent.destroy();
    child.kill("SIGKILL");
  }
});

it("sends all of a large reply to a client that stops reading for a while", async () => {
  const child = start(true);
  const agent = new Agent({ keepAlive: true });
  try {
    const [port] = await once(child, "message");
    const reply = once(get({ host: "127.0.0.1", port, agent, path: "/large" }), "response");
    await once(child, "message");
    const exit = once(child, "exit");
    const ended = once(child, "message");
    child.kill("SIGTERM");
    const [response] = await reply;
    const [{ unsent }] = await ended;
    expect(unsent).toBeGreaterThan(0);
    // Nothing reads the reply yet, so anything that closes its connection now cuts it off.
    await setTimeout(300);
    let received = 0;
    for await (const chunk of response) received += chunk.length;
    expect(received).toBe(LARGE);
    expect(await exit).toEqual([143, null]);
  } finally {
    agent.destroy();
    child.kill("SIGKILL");
  }
});

it("leaves SIGTERM able to end a process that doesn't handle it", async () => {
  const child = start(false);
  try {
    await once(child, "message");
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    expect(await exit).toEqual([null, "SIGTERM"]);
  } finally {
    child.kill("SIGKILL");
  }
});

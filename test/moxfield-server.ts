import { once } from "node:events";
import { createServer as createTcpServer, type AddressInfo } from "node:net";

export async function refusedPort(): Promise<number> {
  const ipv4 = createTcpServer().listen(0, "127.0.0.1");
  await once(ipv4, "listening");
  const { port } = ipv4.address() as AddressInfo;
  const ipv6 = createTcpServer().listen(port, "::1");
  await once(ipv6, "listening");
  await Promise.all([ipv4, ipv6].map((server) => new Promise((resolve) => server.close(resolve))));
  return port;
}

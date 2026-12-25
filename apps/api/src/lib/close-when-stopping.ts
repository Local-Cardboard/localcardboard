import { subscribe } from "node:diagnostics_channel";

/**
 * Lets a stopping site exit once it has answered the requests in progress. On SIGTERM, Next.js
 * closes the connections that are idle and waits for the rest, but one busy at that moment would
 * stay open for the whole keep-alive time after its reply. Close each as its reply finishes.
 * Node's closeIdleConnections() is no substitute: it cuts off a reply still on its way out.
 */
export function closeConnectionsWhenStopping() {
  // Only add to a shutdown Next.js runs. Alone, a listener here would keep SIGTERM from stopping us.
  if (process.env.NODE_ENV !== "production" || process.listenerCount("SIGTERM") === 0) return;
  process.once("SIGTERM", () => {
    subscribe("http.server.response.finish", (message) => {
      (message as { socket?: { destroySoon(): void } }).socket?.destroySoon();
    });
  });
}

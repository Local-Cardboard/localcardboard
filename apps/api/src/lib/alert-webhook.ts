// Shared Grafana Formatted Webhook client for stock alerts and operational watchdog alerts.
// The receiver's address (LCB_ALERT_URL) is a secret: nothing here may quote it, or raw
// network error messages that can contain it.

export interface WebhookNotice {
  alert_uid: string;
  title: string;
  state: "alerting" | "ok";
  message: string;
}

export const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;

// The network error codes worth telling apart. Any other is only text, which could quote a secret URL.
export const KNOWN_NETWORK_CODES = new Set([
  ...["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "ETIMEDOUT"],
  ...["ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"],
  ...["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_ALTNAME_INVALID"],
  ...["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN"],
  ...["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"],
]);

// Posts to the alert receiver. The shared HTTP client only reads, follows redirects, and names
// the address in its errors, whereas the receiver's address is a secret.
const defaultWebhookFetch: typeof fetch = (input, init) => fetch(input, init);

// Validates that an alert receiver URL is https:// (or loopback http://127.0.0.1 for local
// tests/rehearsal) with no embedded credentials. Returns a safe problem string, or undefined.
export function validateAlertUrl(url: string): string | undefined {
  const address = URL.parse(url);
  const secure =
    address?.protocol === "https:" ||
    (address?.protocol === "http:" && address.hostname === "127.0.0.1");
  // fetch refuses an address with a username or password before it connects.
  if (!secure || address.username || address.password) {
    return secure ? "has a username or password" : "is not an https address";
  }
  return undefined;
}

// Tries again after 1, 2 and 4 minutes, then every 5. Half a minute less leaves room for a timer
// that fires a little early (30s, 30s, 90s, 210s, 270s).
export function waitAfterFailure(failures: number): number {
  return Math.min(5, 2 ** Math.max(0, failures - 1)) * 60_000 - 30_000;
}

// Posts a formatted webhook notice. Returns a safe failure reason, or undefined if accepted.
export async function postWebhook(
  url: string,
  notice: WebhookNotice,
  send: typeof fetch = defaultWebhookFetch,
  timeoutMs = DEFAULT_WEBHOOK_TIMEOUT_MS,
): Promise<string | undefined> {
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notice),
      // Following one would give the notice to another address, or drop it and still answer 200.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel();
    return response.ok ? undefined : `HTTP ${response.status}`;
  } catch (error) {
    if (!(error instanceof Error)) return "request failed";
    if (error.name === "TimeoutError") return `no answer in ${timeoutMs / 1000} seconds`;
    const code = error.cause instanceof Error && "code" in error.cause ? error.cause.code : null;
    return typeof code === "string" && KNOWN_NETWORK_CODES.has(code) ? code : "request failed";
  }
}

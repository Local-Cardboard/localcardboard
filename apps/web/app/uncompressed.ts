const ON_THIS_MACHINE = ["127.0.0.1", "localhost", "[::1]"];

/** True when the origin points at a service running on this same machine. */
export const isOnThisMachine = (origin: string) =>
  ON_THIS_MACHINE.includes(URL.parse(origin)?.hostname ?? "");

const UNCOMPRESSED: Record<string, string> = { "Accept-Encoding": "identity" };
const NONE: Record<string, string> = {};

/**
 * Asks a co-located player API not to compress its reply, since packing and unpacking on loopback
 * only costs CPU time. Off-host origins keep standard compression negotiation.
 */
export const headersForApi = (origin: string): Record<string, string> =>
  isOnThisMachine(origin) ? UNCOMPRESSED : NONE;

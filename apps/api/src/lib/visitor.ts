import { z } from "zod";

// Map IPv4 to IPv6 first, so URL gives both spellings of the same address one key.
const clientAddress = z.union([z.ipv4().transform((ip) => `::ffff:${ip}`), z.ipv6()]);

// One home or phone usually has a whole /64 of IPv6 addresses and can send from any of them,
// so an IPv6 visitor counts by its first four groups. `address` is as URL writes it.
function visitorOf(address: string): string {
  if (address.startsWith("[::ffff:")) return address;
  const [before = "", after] = address.slice(1, -1).split("::");
  const groups = before ? before.split(":") : [];
  if (after !== undefined) {
    const last = after ? after.split(":") : [];
    groups.push(...Array<string>(8 - groups.length - last.length).fill("0"), ...last);
  }
  const network = groups.slice(0, 4).join(":");
  return `[${network}::]`;
}

/** Whose request this is, by the address Cloudflare Tunnel sends. Never log or store it. */
export function visitorFrom(headers: Headers): string | undefined {
  const address = clientAddress.safeParse(headers.get("CF-Connecting-IP"));
  const written = address.success && URL.parse(`http://[${address.data}]`)?.hostname;
  return written ? visitorOf(written) : undefined;
}

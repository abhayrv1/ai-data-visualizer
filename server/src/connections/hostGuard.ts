import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/*
 * SSRF guard. "Connect a database" means OUR server opens a TCP connection to any
 * host and port a visitor types. Without a check, someone could use the deployed
 * server to probe its private network (10.x, 192.168.x, internal services) or the
 * cloud metadata endpoint (169.254.169.254), which can leak cloud credentials.
 *
 *  - Link-local addresses (metadata endpoints) are ALWAYS blocked.
 *  - Private and loopback addresses are blocked unless ALLOW_PRIVATE_DB_HOSTS=true,
 *    which is the default outside production so local development works.
 *
 * We resolve the hostname and check EVERY address it resolves to, so a public-looking
 * name that points at 10.0.0.5 is caught too.
 */

export class HostNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostNotAllowedError";
  }
}

export type AddressKind = "public" | "private" | "loopback" | "link-local" | "reserved";

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inRange(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

/** Classify an IP address (pure, unit-tested). */
export function classifyAddress(address: string): AddressKind {
  let ip = address.toLowerCase().replace(/^\[|\]$/g, "");

  // IPv4-mapped IPv6 (::ffff:10.0.0.1) → check the IPv4 part
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1];

  if (isIP(ip) === 4) {
    if (inRange(ip, "127.0.0.0/8")) return "loopback";
    if (inRange(ip, "169.254.0.0/16")) return "link-local";
    if (inRange(ip, "10.0.0.0/8") || inRange(ip, "172.16.0.0/12") || inRange(ip, "192.168.0.0/16")) return "private";
    if (inRange(ip, "100.64.0.0/10")) return "private"; // carrier-grade NAT
    if (inRange(ip, "0.0.0.0/8") || inRange(ip, "224.0.0.0/4") || inRange(ip, "240.0.0.0/4")) return "reserved";
    return "public";
  }

  if (isIP(ip) === 6) {
    if (ip === "::1") return "loopback";
    if (ip === "::") return "reserved";
    if (/^fe[89ab]/.test(ip)) return "link-local"; // fe80::/10
    if (/^f[cd]/.test(ip)) return "private"; // fc00::/7 unique local
    if (/^ff/.test(ip)) return "reserved"; // multicast
    return "public";
  }

  return "reserved";
}

export function privateHostsAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ALLOW_PRIVATE_DB_HOSTS !== undefined) return env.ALLOW_PRIVATE_DB_HOSTS === "true";
  return env.NODE_ENV !== "production";
}

/** Resolve `host` and throw HostNotAllowedError if any address is off-limits. */
export async function assertHostAllowed(host: string, allowPrivate = privateHostsAllowed()): Promise<void> {
  const bare = host.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(bare)) {
    addresses = [bare];
  } else {
    try {
      addresses = (await lookup(bare, { all: true })).map((a) => a.address);
    } catch {
      throw new HostNotAllowedError(`The host "${host}" couldn't be found. Check the spelling.`);
    }
  }

  for (const address of addresses) {
    const kind = classifyAddress(address);
    if (kind === "link-local" || kind === "reserved") {
      throw new HostNotAllowedError(`Connecting to ${host} isn't allowed.`);
    }
    if ((kind === "private" || kind === "loopback") && !allowPrivate) {
      throw new HostNotAllowedError(
        `${host} is a private or local address. This server only connects to databases reachable on the internet.`
      );
    }
  }
}

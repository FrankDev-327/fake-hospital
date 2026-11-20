import { lookup } from 'node:dns/promises';

/** How long the list of copies behind a service name is reused before asking DNS again. */
const DNS_CACHE_MS = 5_000;

export interface Upstream {
  name: string;
  /** e.g. http://identity:3000 */
  baseUrl: URL;
}

/** UPSTREAMS="identity=http://identity:3000,patients=http://patients:3000" */
export function parseUpstreams(raw: string | undefined): Map<string, Upstream> {
  const upstreams = new Map<string, Upstream>();
  for (const entry of (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [name, url] = entry.split('=');
    if (!name || !url) throw new Error(`Bad UPSTREAMS entry: "${entry}"`);
    upstreams.set(name, { name, baseUrl: new URL(url) });
  }
  return upstreams;
}

/**
 * Turns a service name into the addresses of all its copies and hands them out in turn
 * (round robin). In Docker Compose a service with 2 replicas resolves to 2 IPs; in Kubernetes
 * a headless service does the same.
 *
 * Why not just fetch("http://identity:3000")? Node keeps the connection alive and would send
 * almost everything to the first copy it reached. Picking the IP per request spreads the load
 * and lets us try the other copy when one is down.
 */
export class AddressBook {
  private readonly cache = new Map<
    string,
    { addresses: string[]; expiresAt: number }
  >();
  private readonly counters = new Map<string, number>();

  /** All copies, starting from the next one in the rotation. */
  async addressesFor(host: string): Promise<string[]> {
    const addresses = await this.resolve(host);
    const start = (this.counters.get(host) ?? 0) % addresses.length;
    this.counters.set(host, start + 1);
    return [...addresses.slice(start), ...addresses.slice(0, start)];
  }

  /** Forget a host's addresses (e.g. after a connection error, a copy may have been replaced). */
  invalidate(host: string) {
    this.cache.delete(host);
  }

  private async resolve(host: string): Promise<string[]> {
    const cached = this.cache.get(host);
    if (cached && cached.expiresAt > Date.now()) return cached.addresses;
    const results = await lookup(host, { all: true, family: 4 });
    const addresses = results.map((r) => r.address).sort();
    this.cache.set(host, { addresses, expiresAt: Date.now() + DNS_CACHE_MS });
    return addresses;
  }
}

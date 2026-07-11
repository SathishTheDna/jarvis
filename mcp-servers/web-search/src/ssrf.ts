import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'

/**
 * SSRF hardening for `fetch_page_content`. The scraper must only ever reach
 * public internet hosts over http/https — never internal/private, loopback,
 * link-local, or cloud-metadata addresses. We validate the scheme, reject
 * credentialed/odd URLs, and resolve the hostname to check EVERY candidate IP
 * (defeating DNS-rebinding to a private address).
 */

export class SsrfError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SsrfError'
  }
}

/** Parse an IPv4 dotted-quad into its 32-bit integer, or null if invalid. */
function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = value * 256 + octet
  }
  return value >>> 0
}

function inV4Range(value: number, cidrBase: string, prefix: number): boolean {
  const base = ipv4ToInt(cidrBase)
  if (base === null) return false
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  return (value & mask) === (base & mask)
}

/** True if an IPv4 address is private / loopback / link-local / reserved. */
function isPrivateIPv4(ip: string): boolean {
  const value = ipv4ToInt(ip)
  if (value === null) return true // unparseable ⇒ treat as unsafe
  return (
    inV4Range(value, '0.0.0.0', 8) || // "this" network
    inV4Range(value, '10.0.0.0', 8) || // private
    inV4Range(value, '100.64.0.0', 10) || // CGNAT
    inV4Range(value, '127.0.0.0', 8) || // loopback
    inV4Range(value, '169.254.0.0', 16) || // link-local + cloud metadata (169.254.169.254)
    inV4Range(value, '172.16.0.0', 12) || // private
    inV4Range(value, '192.0.0.0', 24) || // IETF protocol assignments
    inV4Range(value, '192.0.2.0', 24) || // TEST-NET-1
    inV4Range(value, '192.168.0.0', 16) || // private
    inV4Range(value, '198.18.0.0', 15) || // benchmarking
    inV4Range(value, '198.51.100.0', 24) || // TEST-NET-2
    inV4Range(value, '203.0.113.0', 24) || // TEST-NET-3
    inV4Range(value, '224.0.0.0', 4) || // multicast
    inV4Range(value, '240.0.0.0', 4) // reserved / broadcast
  )
}

/** True if an IPv6 address is loopback / ULA / link-local / mapped-private. */
function isPrivateIPv6(ip: string): boolean {
  const addr = ip.toLowerCase().split('%')[0] ?? ''
  if (addr === '::1' || addr === '::') return true
  // IPv4-mapped (::ffff:a.b.c.d) — validate the embedded IPv4.
  const mapped = addr.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/)
  if (mapped && mapped[1]) return isPrivateIPv4(mapped[1])
  return (
    addr.startsWith('fc') || // fc00::/7 unique-local
    addr.startsWith('fd') ||
    addr.startsWith('fe8') || // fe80::/10 link-local
    addr.startsWith('fe9') ||
    addr.startsWith('fea') ||
    addr.startsWith('feb')
  )
}

function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip)
  if (kind === 4) return isPrivateIPv4(ip)
  if (kind === 6) return isPrivateIPv6(ip)
  return true // not a valid IP ⇒ unsafe
}

/**
 * Validate a URL is a safe, public http(s) target. Throws {@link SsrfError} on
 * any violation. Resolves the hostname and rejects if ANY resolved address is
 * private/loopback/link-local/metadata. Returns the parsed URL on success.
 */
export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new SsrfError('Invalid URL')
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfError(`Blocked scheme: ${url.protocol} (only http/https allowed)`)
  }
  if (url.username || url.password) {
    throw new SsrfError('Credentials in URL are not allowed')
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '') // strip IPv6 brackets

  // Literal IP host: check directly.
  if (isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new SsrfError(`Blocked non-public address: ${hostname}`)
    }
    return url
  }

  // Obvious internal names.
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.internal')) {
    throw new SsrfError(`Blocked internal hostname: ${hostname}`)
  }

  // Resolve and validate every candidate address (anti DNS-rebinding).
  let addresses: { address: string }[]
  try {
    addresses = await lookup(hostname, { all: true })
  } catch {
    throw new SsrfError(`Could not resolve host: ${hostname}`)
  }
  if (addresses.length === 0) {
    throw new SsrfError(`Host did not resolve: ${hostname}`)
  }
  for (const { address } of addresses) {
    if (isPrivateIp(address)) {
      throw new SsrfError(`Host ${hostname} resolves to a non-public address (${address})`)
    }
  }

  return url
}

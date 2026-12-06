// The one answer to "does this host point at our own machine or a private network?" for
// every server-side fetch or socket a caller can aim: the open-HTTP proxy, web embeds, link
// previews and the database proxies. It used to exist twice (openHttp.ts and webEmbeds.ts)
// with different rules, and each copy had a bypass the other did not.
//
// Hostname rules only. A public name that RESOLVES into a private range (DNS rebinding) is
// left to the platform's egress rules; this removes every case reachable by spelling.

const BLOCKED_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data'
])
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal']

function ipv4Parts(host: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null
  const parts = host.split('.').map(Number)
  return parts.every((part) => part <= 255) ? parts : null
}

function isPrivateIpv4(host: string): boolean {
  const parts = ipv4Parts(host)
  if (!parts) return false
  const [a, b] = parts as [number, number]
  return (
    a === 0 || // this network
    a === 10 ||
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local, cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    a >= 224 // multicast, reserved
  )
}

/** The eight hextets of an IPv6 literal (no brackets), or null. A trailing dotted quad
 *  (`::ffff:127.0.0.1`) is folded into the last two hextets first. */
function ipv6Hextets(host: string): number[] | null {
  if (!host.includes(':')) return null
  let text = host
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (dotted) {
    const quad = ipv4Parts(dotted[1]!)
    if (!quad) return null
    text = `${text.slice(0, dotted.index)}${((quad[0]! << 8) | quad[1]!).toString(16)}:${((quad[2]! << 8) | quad[3]!).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return groups.map((g) => Number.parseInt(g, 16))
}

function isPrivateIpv6(host: string): boolean {
  const hextets = ipv6Hextets(host)
  if (!hextets) return false
  const first = hextets[0]!
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  if ((first & 0xffc0) === 0xfec0) return true // fec0::/10 site local (deprecated, still private)
  if (first >= 0xff00) return true // ff00::/8 multicast
  // The `::` forms: unspecified, loopback, and IPv4 embedded as ::ffff:a.b.c.d or ::a.b.c.d.
  if (!hextets.slice(0, 5).every((h) => h === 0)) return false
  if (hextets[5] !== 0 && hextets[5] !== 0xffff) return false
  const [high, low] = [hextets[6]!, hextets[7]!]
  if (hextets[5] === 0 && high === 0 && low <= 1) return true // :: and ::1
  return isPrivateIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`)
}

/**
 * The host the way fetch would connect to it: lower-cased, no brackets, no trailing dot, and
 * every IPv4 spelling (`127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1`) normalised to a
 * dotted quad by the URL parser. Null when it is not a valid host at all.
 */
function canonicalHost(host: string): string | null {
  const raw = host.trim().toLowerCase()
  if (!raw) return null
  const wrapped = raw.includes(':') && !raw.startsWith('[') ? `[${raw}]` : raw
  try {
    const parsed = new URL(`http://${wrapped}/`)
    if (parsed.port || parsed.username || parsed.pathname !== '/') return null
    return parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  } catch {
    return null
  }
}

/** True for loopback, private, link-local, metadata and reserved hosts. Accepts a URL's
 *  `hostname` or a raw host string; anything that does not parse as a host counts as
 *  private, so a malformed value fails closed. */
export function isPrivateHost(host: string): boolean {
  const bare = canonicalHost(host)
  if (bare === null) return true
  return (
    BLOCKED_NAMES.has(bare) ||
    BLOCKED_SUFFIXES.some((suffix) => bare.endsWith(suffix)) ||
    isPrivateIpv4(bare) ||
    isPrivateIpv6(bare)
  )
}

/** True only for the local machine. The opposite gate to isPrivateHost: the IB gateway and
 *  IQFeed proxies may connect NOWHERE else, so they cannot be aimed at internal services. */
export function isLoopbackHost(host: string): boolean {
  const bare = canonicalHost(host)
  if (bare === null) return false
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true
  if (bare === '::1' || bare === '0.0.0.0') return true
  return ipv4Parts(bare)?.[0] === 127
}

export const PRIVATE_DB_HOST_MESSAGE = 'Private or local database hosts are not reachable from the cloud'

/** The database proxies connect wherever the caller says. In production a private target can
 *  only mean OUR network (the container's neighbours, cloud metadata), so it is refused;
 *  `nuxt dev` keeps a localhost database working. */
export function isRefusedDbHost(host: string): boolean {
  return !import.meta.dev && isPrivateHost(host)
}

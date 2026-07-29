// Per-account IP deny list: normalization and matching.
//
// Pure and dependency-free so the whole policy is unit-testable and cheap enough to
// run inline on every device heartbeat (no round trip, no `inet` casts that would
// throw on a malformed stored value).
//
// A block entry is either an exact address or a CIDR range. Matching is done on the
// address BITS, not on the string: '203.0.113.9' and '::ffff:203.0.113.9' are the
// same host, '2001:db8::1' and '2001:0db8:0000::0001' are the same address, and a
// user who blocks '203.0.113.0/24' means the whole /24. Anything unparseable never
// matches — a bad row must not become an accidental allow-everything OR
// block-everything.

/** A normalized address: the family plus its big-endian bytes. */
interface ParsedIp {
  family: 4 | 6
  bytes: number[]
}

function parseIpv4(text: string): ParsedIp | null {
  const parts = text.split('.')
  if (parts.length !== 4) return null
  const bytes: number[] = []
  for (const part of parts) {
    // Reject '01', '+1', ' 1' and other things Number() would happily accept: a
    // permissive parser here means two spellings of one address, only one of them
    // blocked. Leading zeros are rejected outright because they are genuinely
    // ambiguous — some resolvers read '010' as octal 8.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    bytes.push(n)
  }
  return { family: 4, bytes }
}

function parseIpv6(text: string): ParsedIp | null {
  let body = text
  // An IPv4-mapped tail ('::ffff:203.0.113.9') — expand it to two hextets so the
  // rest of the parser only deals with hex groups.
  const dotted = body.lastIndexOf(':') + 1
  if (body.slice(dotted).includes('.')) {
    const v4 = parseIpv4(body.slice(dotted))
    if (!v4) return null
    const hi = ((v4.bytes[0] ?? 0) << 8) | (v4.bytes[1] ?? 0)
    const lo = ((v4.bytes[2] ?? 0) << 8) | (v4.bytes[3] ?? 0)
    body = body.slice(0, dotted) + hi.toString(16) + ':' + lo.toString(16)
  }

  const halves = body.split('::')
  if (halves.length > 2) return null
  const groupsOf = (s: string) => (s === '' ? [] : s.split(':'))
  const head = groupsOf(halves[0] ?? '')
  const tail = halves.length === 2 ? groupsOf(halves[1] ?? '') : []

  const explicit = [...head, ...tail]
  if (explicit.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null
  // '::' stands for AT LEAST one zero group; without it the address must be complete.
  if (halves.length === 1 ? explicit.length !== 8 : explicit.length > 7) return null

  const zeros = new Array<string>(8 - explicit.length).fill('0')
  const groups = halves.length === 2 ? [...head, ...zeros, ...tail] : explicit

  const bytes: number[] = []
  for (const g of groups) {
    const n = Number.parseInt(g, 16)
    bytes.push((n >> 8) & 0xff, n & 0xff)
  }
  return { family: 6, bytes }
}

/** Parse an address of either family. Returns null for anything malformed. */
export function parseIp(value: string | null | undefined): ParsedIp | null {
  if (typeof value !== 'string') return null
  let text = value.trim()
  if (!text) return null
  // '[2001:db8::1]:443' / '203.0.113.9:443' — strip the port the edge sometimes keeps.
  if (text.startsWith('[')) {
    const close = text.indexOf(']')
    if (close > 0) text = text.slice(1, close)
  } else if (!text.includes(':') && text.includes('.')) {
    const colon = text.indexOf(':')
    if (colon > 0) text = text.slice(0, colon)
  }
  // A zone id ('fe80::1%eth0') identifies an interface, not an address.
  const zone = text.indexOf('%')
  if (zone > 0) text = text.slice(0, zone)
  return text.includes(':') ? parseIpv6(text) : parseIpv4(text)
}

/**
 * Canonical text form of an address, or null if it doesn't parse.
 *
 * This is what gets STORED — both on the device row and in the deny list — so the
 * unique(user_id, ip) constraint actually dedupes, and so "block the IP shown on
 * this row" compares equal to what the next heartbeat derives.
 *
 * IPv6 is lowercased and fully expanded rather than :: -compressed: unambiguous
 * beats pretty for a value the UI renders next to a "block" button. An
 * IPv4-mapped v6 address collapses to its v4 form, which is what every other tool
 * (and the person reading it) calls that host.
 */
export function normalizeIp(value: string | null | undefined): string | null {
  const parsed = parseIp(value)
  if (!parsed) return null
  if (parsed.family === 4) return parsed.bytes.join('.')
  // ::ffff:a.b.c.d — the v4 host it really is.
  const b = parsed.bytes
  if (isV4Mapped(parsed)) return `${b[12]}.${b[13]}.${b[14]}.${b[15]}`
  const groups: string[] = []
  for (let i = 0; i < 16; i += 2) {
    groups.push((((b[i] ?? 0) << 8) | (b[i + 1] ?? 0)).toString(16))
  }
  return groups.join(':')
}

/** True for the ::ffff:0:0/96 range — an IPv4 host wearing a v6 costume. */
function isV4Mapped(parsed: ParsedIp): boolean {
  const b = parsed.bytes
  return parsed.family === 6 && b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff
}

/** A parsed deny-list entry: an address plus how many leading bits must match. */
export interface IpRule {
  family: 4 | 6
  bytes: number[]
  prefix: number
}

/**
 * Parse an exact address or CIDR range into a rule. Null if malformed.
 *
 * A v4-mapped entry ('::ffff:203.0.113.9') is demapped to its v4 rule, because the
 * address it denies IS a v4 host and that is the family normalizeIp() will report
 * for the device connecting from it — left as v6, the families would never match
 * and the block would silently do nothing.
 */
export function parseIpRule(value: string | null | undefined): IpRule | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  const slash = text.lastIndexOf('/')

  let ip: ParsedIp | null
  let prefix: number
  if (slash < 0) {
    ip = parseIp(text)
    if (!ip) return null
    prefix = ip.family === 4 ? 32 : 128
  } else {
    ip = parseIp(text.slice(0, slash))
    if (!ip) return null
    const raw = text.slice(slash + 1)
    if (!/^\d{1,3}$/.test(raw)) return null
    prefix = Number(raw)
    if (prefix > (ip.family === 4 ? 32 : 128)) return null
  }

  if (isV4Mapped(ip) && prefix >= 96) {
    return { family: 4, bytes: ip.bytes.slice(12), prefix: prefix - 96 }
  }
  return { ...ip, prefix }
}

/** Whether `ip` falls inside `rule`. Different families never match. */
export function ipMatchesRule(ip: string | null | undefined, rule: IpRule): boolean {
  const parsed = parseIp(ip)
  if (!parsed || parsed.family !== rule.family) return false
  let bitsLeft = rule.prefix
  for (let i = 0; i < parsed.bytes.length && bitsLeft > 0; i++) {
    const width = Math.min(8, bitsLeft)
    // Compare only the significant high bits of the final, partial byte.
    const mask = width === 8 ? 0xff : (0xff << (8 - width)) & 0xff
    if (((parsed.bytes[i] ?? 0) & mask) !== ((rule.bytes[i] ?? 0) & mask)) return false
    bitsLeft -= width
  }
  return true
}

/**
 * The deny-list entry that blocks `ip`, or null if none does.
 *
 * Returns the ENTRY (not a boolean) so the caller can tell the user which rule
 * caught them — "blocked by 203.0.113.0/24" is actionable, "blocked" is not.
 * Unparseable entries are skipped, never treated as a match.
 */
export function findBlockingRule<T extends { ip: string }>(ip: string | null | undefined, blocks: readonly T[]): T | null {
  if (!ip) return null
  for (const block of blocks) {
    const rule = parseIpRule(block.ip)
    if (rule && ipMatchesRule(ip, rule)) return block
  }
  return null
}

/**
 * Canonical storage form for a deny-list entry, or null if it isn't a usable
 * address/range. A host-bits-set CIDR ('203.0.113.9/24') is kept verbatim in
 * network form so the stored rule reads as the range it actually denies.
 */
export function normalizeIpRule(value: string | null | undefined): string | null {
  const rule = parseIpRule(value)
  if (!rule) return null
  const full = rule.family === 4 ? 32 : 128
  const bytes = rule.bytes.slice()
  // Zero the host bits so /24 entries written three different ways store as one.
  let bitsLeft = rule.prefix
  for (let i = 0; i < bytes.length; i++) {
    const width = Math.min(8, Math.max(0, bitsLeft))
    const mask = width === 8 ? 0xff : (0xff << (8 - width)) & 0xff
    bytes[i] = (bytes[i] ?? 0) & mask
    bitsLeft -= 8
  }
  // Formatted here rather than through normalizeIp(): a masked v6 range can land on
  // the ::ffff: prefix, and normalizeIp would collapse it to v4 text — leaving a v6
  // prefix length attached to a v4 address ('203.0.113.0/96'), which denies nothing.
  const text =
    rule.family === 4
      ? bytes.join('.')
      : Array.from({ length: 8 }, (_, i) => (((bytes[i * 2] ?? 0) << 8) | (bytes[i * 2 + 1] ?? 0)).toString(16)).join(':')
  return rule.prefix === full ? text : `${text}/${rule.prefix}`
}

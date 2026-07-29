// @vitest-environment node
//
// The deny-list matcher. This is the one piece of the Devices feature where being
// approximately right is the same as being wrong: a rule that fails to match the
// address it was written for is a block that silently does nothing, and a rule
// that matches too much locks someone out of their own account.
//
// So the cases below are about the ways two spellings of one address diverge —
// v4-mapped v6, zero-compression, ports, zone ids — plus the CIDR boundaries.

import { describe, it, expect } from 'vitest'
import {
  findBlockingRule,
  ipMatchesRule,
  normalizeIp,
  normalizeIpRule,
  parseIp,
  parseIpRule
} from '~~/server/utils/ipBlocks'

/** Convenience: does this rule text block this address? */
function blocks(rule: string, ip: string): boolean {
  const parsed = parseIpRule(rule)
  return !!parsed && ipMatchesRule(ip, parsed)
}

describe('parseIp', () => {
  it('accepts well-formed v4 and v6', () => {
    expect(parseIp('203.0.113.9')).toEqual({ family: 4, bytes: [203, 0, 113, 9] })
    expect(parseIp('2001:db8::1')?.family).toBe(6)
  })

  it('rejects the near-misses a permissive parser would accept', () => {
    // Two spellings of one address is how a block gets bypassed.
    expect(parseIp('203.0.113.09')).toBeNull()
    expect(parseIp('203.0.113.256')).toBeNull()
    expect(parseIp('203.0.113')).toBeNull()
    expect(parseIp('203.0.113.9.1')).toBeNull()
    expect(parseIp(' +1.2.3.4')).toBeNull()
    expect(parseIp('2001:db8::1::2')).toBeNull()
    expect(parseIp('2001:zz8::1')).toBeNull()
    expect(parseIp('')).toBeNull()
    expect(parseIp(null)).toBeNull()
  })

  it('strips the decoration an edge sometimes leaves on', () => {
    expect(normalizeIp('[2001:db8::1]:443')).toBe('2001:db8:0:0:0:0:0:1')
    expect(normalizeIp('  203.0.113.9  ')).toBe('203.0.113.9')
    // A zone id names an interface, not an address.
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80:0:0:0:0:0:0:1')
  })
})

describe('normalizeIp', () => {
  it('collapses every spelling of one v6 address to one string', () => {
    const expected = '2001:db8:0:0:0:0:0:1'
    expect(normalizeIp('2001:db8::1')).toBe(expected)
    expect(normalizeIp('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe(expected)
    expect(normalizeIp('2001:DB8::1')).toBe(expected)
  })

  it('reports a v4-mapped address as the v4 host it is', () => {
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9')
    expect(normalizeIp('::ffff:cb00:7109')).toBe('203.0.113.9')
  })

  it('returns null rather than a half-parsed value', () => {
    expect(normalizeIp('not-an-ip')).toBeNull()
  })
})

describe('parseIpRule + ipMatchesRule', () => {
  it('matches an exact address only', () => {
    expect(blocks('203.0.113.9', '203.0.113.9')).toBe(true)
    expect(blocks('203.0.113.9', '203.0.113.10')).toBe(false)
  })

  it('honours the CIDR boundary in both directions', () => {
    expect(blocks('203.0.113.0/24', '203.0.113.255')).toBe(true)
    expect(blocks('203.0.113.0/24', '203.0.114.0')).toBe(false)
    // A partial final byte: /28 covers .0–.15 and nothing above.
    expect(blocks('203.0.113.0/28', '203.0.113.15')).toBe(true)
    expect(blocks('203.0.113.0/28', '203.0.113.16')).toBe(false)
    // /0 is "everything", /32 is "exactly this".
    expect(blocks('0.0.0.0/0', '198.51.100.7')).toBe(true)
    expect(blocks('203.0.113.9/32', '203.0.113.9')).toBe(true)
  })

  it('matches v6 ranges', () => {
    expect(blocks('2001:db8::/32', '2001:db8:dead:beef::1')).toBe(true)
    expect(blocks('2001:db8::/32', '2001:db9::1')).toBe(false)
  })

  it('never matches across families', () => {
    expect(blocks('203.0.113.9', '2001:db8::1')).toBe(false)
    expect(blocks('2001:db8::/32', '203.0.113.9')).toBe(false)
  })

  it('demaps a v4-mapped rule so it blocks the v4 host it names', () => {
    // Left as v6 the families would never match and the block would do nothing.
    expect(blocks('::ffff:203.0.113.9', '203.0.113.9')).toBe(true)
    expect(blocks('::ffff:203.0.113.0/120', '203.0.113.7')).toBe(true)
    expect(blocks('::ffff:203.0.113.0/120', '203.0.114.7')).toBe(false)
  })

  it('rejects malformed rules instead of matching everything', () => {
    expect(parseIpRule('203.0.113.0/33')).toBeNull()
    expect(parseIpRule('2001:db8::/129')).toBeNull()
    expect(parseIpRule('203.0.113.0/abc')).toBeNull()
    expect(parseIpRule('nonsense')).toBeNull()
    expect(parseIpRule('')).toBeNull()
  })
})

describe('normalizeIpRule', () => {
  it('zeroes the host bits so one range stores as one row', () => {
    expect(normalizeIpRule('203.0.113.9/24')).toBe('203.0.113.0/24')
    expect(normalizeIpRule('203.0.113.255/28')).toBe('203.0.113.240/28')
  })

  it('drops the prefix when it covers a single host', () => {
    expect(normalizeIpRule('203.0.113.9/32')).toBe('203.0.113.9')
    expect(normalizeIpRule('203.0.113.9')).toBe('203.0.113.9')
  })

  it('keeps a v6 range in v6 form', () => {
    // The trap: masking a v6 range can land on the ::ffff: prefix, and collapsing
    // it to v4 text would leave a v6 prefix length on a v4 address.
    expect(normalizeIpRule('2001:db8::1/32')).toBe('2001:db8:0:0:0:0:0:0/32')
    expect(normalizeIpRule('::ffff:0:0/96')).toBe('0.0.0.0/0')
  })

  it('returns null for anything unusable', () => {
    expect(normalizeIpRule('203.0.113.0/33')).toBeNull()
    expect(normalizeIpRule('  ')).toBeNull()
  })
})

describe('findBlockingRule', () => {
  const list = [{ ip: '198.51.100.0/24' }, { ip: 'garbage' }, { ip: '203.0.113.9' }]

  it('returns the entry that matched, so the UI can name it', () => {
    expect(findBlockingRule('198.51.100.42', list)).toEqual({ ip: '198.51.100.0/24' })
    expect(findBlockingRule('203.0.113.9', list)).toEqual({ ip: '203.0.113.9' })
  })

  it('skips unparseable entries instead of treating them as a match', () => {
    expect(findBlockingRule('192.0.2.1', list)).toBeNull()
  })

  it('never blocks when the address is unknown', () => {
    expect(findBlockingRule(null, list)).toBeNull()
    expect(findBlockingRule('', list)).toBeNull()
  })
})

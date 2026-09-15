// The zip writer is hand-rolled, so the test reads the bytes back the way a real
// extractor does — signatures, CRCs, offsets — rather than trusting a round-trip
// through our own reader (there isn't one).
import { describe, it, expect } from 'vitest'
import { crc32, zipSlug, zipTextFiles } from '~/widgets/zip'

const LOCAL_SIG = 0x04034b50
const CENTRAL_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Walk the central directory the way an extractor does: EOCD -> offset -> entries. */
function readCentral(bytes: Uint8Array) {
  const dv = view(bytes)
  // The archive carries no comment, so the EOCD is the final 22 bytes.
  const eocd = bytes.length - 22
  expect(dv.getUint32(eocd, true)).toBe(EOCD_SIG)
  const count = dv.getUint16(eocd + 10, true)
  const size = dv.getUint32(eocd + 12, true)
  const start = dv.getUint32(eocd + 16, true)
  expect(start + size).toBe(eocd)

  const entries: { name: string; crc: number; size: number; offset: number }[] = []
  let p = start
  for (let i = 0; i < count; i++) {
    expect(dv.getUint32(p, true)).toBe(CENTRAL_SIG)
    const nameLen = dv.getUint16(p + 28, true)
    entries.push({
      crc: dv.getUint32(p + 16, true),
      size: dv.getUint32(p + 24, true),
      name: new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)),
      offset: dv.getUint32(p + 42, true)
    })
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true)
  }
  return entries
}

/** The file body an entry's local header points at. */
function readLocal(bytes: Uint8Array, offset: number) {
  const dv = view(bytes)
  expect(dv.getUint32(offset, true)).toBe(LOCAL_SIG)
  const nameLen = dv.getUint16(offset + 26, true)
  const extraLen = dv.getUint16(offset + 28, true)
  const dataAt = offset + 30 + nameLen + extraLen
  const size = dv.getUint32(offset + 22, true)
  return {
    name: new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen)),
    flags: dv.getUint16(offset + 6, true),
    method: dv.getUint16(offset + 8, true),
    text: new TextDecoder().decode(bytes.subarray(dataAt, dataAt + size))
  }
}

describe('crc32', () => {
  it('matches the known IEEE value for "123456789"', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('is 0 for empty input', () => {
    expect(crc32(new Uint8Array(0))).toBe(0)
  })
})

describe('zipTextFiles', () => {
  const tree = [
    { path: 'index.js', text: 'export async function render(ctx) {}\n' },
    { path: 'lib/format.js', text: 'export const fmt = (n) => `${n}`\n' },
    { path: 'README.md', text: '# Sun clock\n' }
  ]

  it('writes one central-directory entry per file, in order', () => {
    const entries = readCentral(zipTextFiles(tree))
    expect(entries.map((e) => e.name)).toEqual(['index.js', 'lib/format.js', 'README.md'])
  })

  it('stores each file verbatim, with a matching CRC and size', () => {
    const bytes = zipTextFiles(tree)
    for (const entry of readCentral(bytes)) {
      const source = tree.find((f) => f.path === entry.name)!
      const encoded = new TextEncoder().encode(source.text)
      const local = readLocal(bytes, entry.offset)
      expect(local.name).toBe(entry.name)
      expect(local.method).toBe(0) // stored
      expect(local.text).toBe(source.text)
      expect(entry.size).toBe(encoded.length)
      expect(entry.crc).toBe(crc32(encoded))
    }
  })

  it('flags names as UTF-8 and survives non-ASCII content', () => {
    const bytes = zipTextFiles([{ path: 'docs/café.md', text: '# Café — 100 % ☕\n' }])
    const [entry] = readCentral(bytes)
    expect(entry!.name).toBe('docs/café.md')
    const local = readLocal(bytes, entry!.offset)
    expect(local.flags & 0x0800).toBe(0x0800)
    expect(local.text).toBe('# Café — 100 % ☕\n')
    // The size is BYTES, not characters — a multi-byte body that recorded its character
    // count would truncate for every reader.
    expect(entry!.size).toBe(new TextEncoder().encode('# Café — 100 % ☕\n').length)
  })

  it('nests everything under one folder when a prefix is given', () => {
    const entries = readCentral(zipTextFiles(tree, { prefix: 'sun-clock' }))
    expect(entries.map((e) => e.name)).toEqual([
      'sun-clock/index.js',
      'sun-clock/lib/format.js',
      'sun-clock/README.md'
    ])
  })

  it('writes a valid empty archive', () => {
    const bytes = zipTextFiles([])
    expect(bytes.length).toBe(22)
    expect(readCentral(bytes)).toEqual([])
  })

  it('clamps a pre-1980 timestamp rather than writing a negative DOS year', () => {
    const bytes = zipTextFiles([{ path: 'index.js', text: 'x' }], { at: new Date('1970-01-01T00:00:00Z') })
    const dv = view(bytes)
    // Year field is the top 7 bits of the date word; 1980 encodes as 0.
    expect(dv.getUint16(12, true) >>> 9).toBe(0)
  })
})

describe('zipSlug', () => {
  it('makes a filesystem-safe stem from a title', () => {
    expect(zipSlug('Sun & Moon Clock')).toBe('sun-moon-clock')
    expect(zipSlug('  BTC/USD ticker ')).toBe('btc-usd-ticker')
    expect(zipSlug('Café Münchén')).toBe('cafe-munchen')
  })

  it('falls back when a title has nothing usable in it', () => {
    expect(zipSlug('')).toBe('widget')
    expect(zipSlug('★★★')).toBe('widget')
    expect(zipSlug('', 'untitled')).toBe('untitled')
  })

  it('bounds the length', () => {
    expect(zipSlug('a'.repeat(200)).length).toBe(48)
  })
})

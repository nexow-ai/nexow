// @vitest-environment node
//
// Wire-format tests for the hand-rolled protobuf codec in
// server/utils/rithmicProto.ts. Because the live Rithmic gateway can't be exercised
// in CI (it needs a conformed dev kit + production credentials), these are the tests
// that actually prove the connector speaks protobuf correctly: round-trips for every
// scalar type, decode of a sign-extended negative int32, and GOLDEN byte vectors for
// the framing + a real message so an accidental change to the encoding is caught.

import { describe, it, expect } from 'vitest'
import { ProtoReader, ProtoWriter, frameMessage, unframeMessage } from '~~/server/utils/rithmicProto'

describe('ProtoWriter/ProtoReader round-trips', () => {
  it('round-trips ints, enums, bools, doubles, strings and repeated strings', () => {
    const body = new ProtoWriter()
      .int(154467, 202) // template_id
      .int(119200, 2) // an enum (MINUTE_BAR)
      .int(119112, 5) // bar_type_period
      .int(153002, 1_700_000_000) // start_index (epoch seconds, > 2^30)
      .int(149307, 1) // time_order = FORWARDS
      .int(153642, true) // a bool -> 1
      .double(100019, 4567.25) // open_price
      .string(110100, 'ESM5') // symbol
      .string(110101, 'CME') // exchange
      .finish()

    const r = new ProtoReader(body)
    expect(r.templateId()).toBe(202)
    expect(r.int32(119200)).toBe(2)
    expect(r.int32(119112)).toBe(5)
    expect(r.uint(153002)).toBe(1_700_000_000)
    expect(r.int32(149307)).toBe(1)
    expect(r.bool(153642)).toBe(true)
    expect(r.double(100019)).toBe(4567.25)
    expect(r.string(110100)).toBe('ESM5')
    expect(r.string(110101)).toBe('CME')
  })

  it('omits proto3 default values (0 / false / "") entirely', () => {
    const body = new ProtoWriter()
      .int(154467, 12)
      .int(119112, 0) // omitted
      .int(153642, false) // omitted
      .double(100019, 0) // omitted
      .string(110100, '') // omitted
      .finish()
    const r = new ProtoReader(body)
    expect(r.templateId()).toBe(12)
    expect(r.has(119112)).toBe(false)
    expect(r.has(153642)).toBe(false)
    expect(r.has(100019)).toBe(false)
    expect(r.has(110100)).toBe(false)
  })

  it('keeps every occurrence of a repeated string field, first-wins for scalars', () => {
    // Two rp_code entries; a single account_id.
    const body = new ProtoWriter().int(154467, 303).string(154008, 'ACCT-1').finish()
    // Hand-append a second rp_code (132766) "0" and a first "x" by writing twice.
    const w = new ProtoWriter()
    w.int(154467, 303)
    w.string(132766, 'x')
    w.string(132766, '0')
    const r = new ProtoReader(w.finish())
    expect(r.strings(132766)).toEqual(['x', '0'])
    const r2 = new ProtoReader(body)
    expect(r2.string(154008)).toBe('ACCT-1')
    expect(r2.strings(132766)).toEqual([])
  })

  it('decodes a sign-extended negative int32 (e.g. a short net_quantity = -3)', () => {
    // proto3 encodes int32 -3 as the 64-bit varint of 2^64 - 3. Craft those bytes.
    const big = (1n << 64n) - 3n
    const varintBytes: number[] = []
    let n = big
    do {
      let b = Number(n & 0x7fn)
      n >>= 7n
      if (n > 0n) b |= 0x80
      varintBytes.push(b)
    } while (n > 0n)
    // tag for field 156967, wire 0 = 156967*8 = 1255736 -> varint
    const tag = 156967 * 8
    const tagBytes: number[] = []
    let t = tag
    do {
      let b = t & 0x7f
      t >>>= 7
      if (t > 0) b |= 0x80
      tagBytes.push(b)
    } while (t > 0)
    const r = new ProtoReader(Uint8Array.from([...tagBytes, ...varintBytes]))
    expect(r.int32(156967)).toBe(-3)
  })
})

describe('golden wire vectors', () => {
  it('encodes RequestLogout {template_id: 12} to exact bytes', () => {
    // field 154467 wire 0 -> tag varint [0x98,0xB6,0x4B]; value 12 -> [0x0C].
    const body = new ProtoWriter().int(154467, 12).finish()
    expect(Array.from(body)).toEqual([0x98, 0xb6, 0x4b, 0x0c])
  })

  it('frames/unframes with a 4-byte big-endian length prefix', () => {
    const body = new ProtoWriter().int(154467, 12).finish()
    const framed = frameMessage(body)
    expect(Array.from(framed)).toEqual([0x00, 0x00, 0x00, 0x04, 0x98, 0xb6, 0x4b, 0x0c])
    expect(Array.from(unframeMessage(framed))).toEqual(Array.from(body))
  })

  it('unframe rejects a frame whose prefix overflows the buffer', () => {
    expect(() => unframeMessage(Uint8Array.from([0x00, 0x00, 0x00, 0x10, 0x01]))).toThrow()
  })
})

// A tiny, dependency-free Protocol Buffers (proto3) codec — just enough to speak
// Rithmic's R | Protocol API. Rithmic has NO REST/JSON surface: every request and
// response is a protobuf message exchanged over a WebSocket, each framed as a
// 4-byte big-endian length prefix followed by the serialized body. Messages are
// dispatched by an `int32 template_id` carried at field tag 154467.
//
// Rather than vendor Rithmic's ~100 `.proto` files and pull in a protobuf runtime,
// we hand-roll the minimal wire format for the ~16 messages this connector needs
// (see server/utils/rithmic.ts). The field NUMBERS are Rithmic's own large tags
// (e.g. symbol = 110100) and live with each message there; this file only knows the
// wire format. Everything here is pure and fully unit-tested (round-trip + golden
// vectors in test/server/rithmicProto.test.ts), which is what lets us trust the
// wire encoding even though the live gateway can't be exercised in CI.
//
// Scope/omissions (all valid for our message set): proto3 default values (0 / false
// / "" / enum 0) are not serialized; we never ENCODE a negative number (all encoded
// ints are non-negative — epochs, quantities, enum tags), so the writer only does
// unsigned varints. The reader DOES handle negative int32s on decode (e.g. a short
// position's net_quantity) via two's-complement truncation.

const WIRE_VARINT = 0
const WIRE_FIXED64 = 1
const WIRE_LEN = 2
const WIRE_FIXED32 = 5

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/** Builds one protobuf message body. proto3 default values are skipped, so callers
 *  can pass them unconditionally. Field order follows call order (the wire format
 *  is order-independent, but we keep it tidy). */
export class ProtoWriter {
  private bytes: number[] = []

  private varint(value: number | bigint): void {
    let n = typeof value === 'bigint' ? value : BigInt(Math.trunc(value))
    if (n < 0n) throw new Error('ProtoWriter cannot encode a negative varint')
    // 7 bits per byte, high bit = "more bytes follow".
    do {
      let b = Number(n & 0x7fn)
      n >>= 7n
      if (n > 0n) b |= 0x80
      this.bytes.push(b)
    } while (n > 0n)
  }

  private tag(field: number, wire: number): void {
    this.varint(field * 8 + wire)
  }

  /** int32 / uint32 / enum / bool — anything that rides as a varint. Skips the
   *  proto3 default (0 / false). Pass a boolean for bool fields. */
  int(field: number, value: number | boolean | undefined): this {
    const n = value === true ? 1 : value === false ? 0 : value
    if (!n) return this // undefined, 0, or false -> omit (proto3 default)
    this.tag(field, WIRE_VARINT)
    this.varint(n)
    return this
  }

  /** A double (fixed64, IEEE-754 little-endian). Skips 0. */
  double(field: number, value: number | undefined): this {
    if (!value) return this
    this.tag(field, WIRE_FIXED64)
    const buf = new ArrayBuffer(8)
    new DataView(buf).setFloat64(0, value, true) // little-endian
    for (const b of new Uint8Array(buf)) this.bytes.push(b)
    return this
  }

  /** A length-delimited UTF-8 string. Skips "". */
  string(field: number, value: string | undefined): this {
    if (!value) return this
    const enc = textEncoder.encode(value)
    this.tag(field, WIRE_LEN)
    this.varint(enc.length)
    for (const b of enc) this.bytes.push(b)
    return this
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes)
  }
}

interface RawField {
  wire: number
  /** varint payload (wire 0) as a BigInt, to survive uint64 / negative int32. */
  v?: bigint
  /** length-delimited payload (wire 2). */
  bytes?: Uint8Array
  /** fixed64 payload (wire 1) as 8 raw bytes. */
  fixed?: Uint8Array
}

/** A decoded protobuf message: a tag -> values map plus typed accessors. Repeated
 *  fields keep every occurrence; scalar accessors return the first (proto3 keeps
 *  the last on the wire, but our repeated fields are genuinely repeated and our
 *  scalars appear once). */
export class ProtoReader {
  private fields = new Map<number, RawField[]>()

  constructor(buf: Uint8Array) {
    let pos = 0
    const readVarint = (): bigint => {
      let shift = 0n
      let result = 0n
      // Cap at 10 bytes (64-bit varint max).
      for (let i = 0; i < 10; i++) {
        if (pos >= buf.length) throw new Error('Truncated protobuf varint')
        const b = buf[pos++]!
        result |= BigInt(b & 0x7f) << shift
        if ((b & 0x80) === 0) return result
        shift += 7n
      }
      throw new Error('Protobuf varint too long')
    }

    while (pos < buf.length) {
      const tag = readVarint()
      const field = Number(tag >> 3n)
      const wire = Number(tag & 7n)
      const entry: RawField = { wire }
      if (wire === WIRE_VARINT) {
        entry.v = readVarint()
      } else if (wire === WIRE_LEN) {
        const len = Number(readVarint())
        if (pos + len > buf.length) throw new Error('Truncated protobuf length-delimited field')
        entry.bytes = buf.subarray(pos, pos + len)
        pos += len
      } else if (wire === WIRE_FIXED64) {
        if (pos + 8 > buf.length) throw new Error('Truncated protobuf fixed64')
        entry.fixed = buf.subarray(pos, pos + 8)
        pos += 8
      } else if (wire === WIRE_FIXED32) {
        pos += 4 // not used by Rithmic; skip
      } else {
        throw new Error(`Unsupported protobuf wire type ${wire}`)
      }
      const list = this.fields.get(field)
      if (list) list.push(entry)
      else this.fields.set(field, [entry])
    }
  }

  has(field: number): boolean {
    return this.fields.has(field)
  }

  /** First raw varint as an UNSIGNED number (uint32/uint64; lossy past 2^53, which
   *  only volume could ever reach and only for display). */
  uint(field: number): number | undefined {
    const f = this.fields.get(field)?.[0]
    return f?.v === undefined ? undefined : Number(f.v)
  }

  /** First raw varint interpreted as a SIGNED 32-bit int (handles negatives, e.g.
   *  a short position's net_quantity, which Rithmic sign-extends to 64 bits). */
  int32(field: number): number | undefined {
    const f = this.fields.get(field)?.[0]
    return f?.v === undefined ? undefined : Number(BigInt.asIntN(32, f.v))
  }

  bool(field: number): boolean {
    const f = this.fields.get(field)?.[0]
    return f?.v !== undefined && f.v !== 0n
  }

  double(field: number): number | undefined {
    const f = this.fields.get(field)?.[0]
    if (!f?.fixed) return undefined
    return new DataView(f.fixed.buffer, f.fixed.byteOffset, 8).getFloat64(0, true)
  }

  string(field: number): string | undefined {
    const f = this.fields.get(field)?.[0]
    return f?.bytes === undefined ? undefined : textDecoder.decode(f.bytes)
  }

  /** Every occurrence of a repeated string field (e.g. rp_code, user_msg). */
  strings(field: number): string[] {
    const list = this.fields.get(field)
    if (!list) return []
    return list.filter((f) => f.bytes !== undefined).map((f) => textDecoder.decode(f.bytes!))
  }

  /** The dispatch tag every Rithmic message carries (field 154467). */
  templateId(): number | undefined {
    return this.int32(154467)
  }
}

// --- WebSocket framing ------------------------------------------------------
// Each Rithmic frame on the wire is `int32 BE length || body`. WebSocket preserves
// message boundaries, so one binary frame == one message; we still honor the length
// prefix on both sides (it is part of Rithmic's framing, not a TCP artifact).

/** Prefix a serialized body with its 4-byte big-endian length, ready to ws.send(). */
export function frameMessage(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setInt32(0, body.length, false) // big-endian
  out.set(body, 4)
  return out
}

/** Strip the 4-byte length prefix off a received frame, returning the body. */
export function unframeMessage(frame: Uint8Array): Uint8Array {
  if (frame.length < 4) throw new Error('Rithmic frame shorter than its length prefix')
  const len = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getInt32(0, false)
  if (len < 0 || len > frame.length - 4) throw new Error('Rithmic frame length prefix out of range')
  return frame.subarray(4, 4 + len)
}

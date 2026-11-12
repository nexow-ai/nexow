// A minimal ZIP reader/writer, for moving a widget's source tree — or a whole screen
// bundle — in and out of the app as one file.
//
// Hand-rolled rather than pulled from npm, for the same reason app/widgets/files.ts is
// dependency-free: this runs in the browser on the user's own source, and the part of
// the format we need is small enough to read in one sitting. DEFLATE itself is NOT
// hand-rolled — the platform's CompressionStream does it, so there is no inflate table
// in here and no library in the bundle.
//
// Two writers, because they answer different questions:
//
//   zipTextFiles          sync, every entry STORED. A widget tree is capped at
//                         MAX_TREE_CHARS, so the worst case is a ~300KB download of
//                         text, and a sync call keeps the Code tab's button simple.
//   zipTextFilesDeflated  async, per-entry deflate where it helps. A screen bundle
//                         carries every widget, every version and every conversation
//                         on the screen — tens of megabytes that compress ~8x.
//
// Both emit fully valid archives: `unzip`, macOS Archive Utility, Windows Explorer and
// every language's zip module read them. unzipTextFiles reads both back, plus whatever
// a user's own zip tool produced when they extracted a bundle, edited it and re-zipped
// the folder — which is the entire point of shipping a folder rather than a blob.
//
// Pure apart from the platform codec: it takes text, it returns bytes, and back. The DOM
// work (Blob, download, file picker) belongs to the caller.

/** One file in the archive. `path` is POSIX-relative; directories are implied. */
export interface ZipEntry {
  path: string
  text: string
  /** Raw bytes, for a binary file (a widget's uploaded image, PDF, …). When set, `text` is
   *  ignored by the writers. The readers never set it: they decode every entry as text. */
  data?: Uint8Array
}

// Lazily built, then shared. 256 u32s — cheap to keep, wasteful to recompute per file.
let CRC_TABLE: Uint32Array | null = null

function crcTable(): Uint32Array {
  if (CRC_TABLE) return CRC_TABLE
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  CRC_TABLE = table
  return table
}

/** CRC-32 (IEEE) of a byte run — the checksum every zip entry carries. */
export function crc32(bytes: Uint8Array): number {
  const table = crcTable()
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** MS-DOS packed time/date, the only timestamp the base format has. Seconds are stored
 *  in 2-second units and the epoch is 1980 — a date before that clamps rather than
 *  writing a negative year, which some readers reject outright. */
function dosStamp(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  }
}

/** A growable little-endian byte sink. The archive is written once, front to back. */
class ByteSink {
  private buf = new Uint8Array(1024)
  private len = 0

  private fit(extra: number): void {
    if (this.len + extra <= this.buf.length) return
    let size = this.buf.length * 2
    while (size < this.len + extra) size *= 2
    const next = new Uint8Array(size)
    next.set(this.buf.subarray(0, this.len))
    this.buf = next
  }

  get length(): number {
    return this.len
  }

  u16(v: number): void {
    this.fit(2)
    this.buf[this.len++] = v & 0xff
    this.buf[this.len++] = (v >>> 8) & 0xff
  }

  u32(v: number): void {
    this.fit(4)
    this.buf[this.len++] = v & 0xff
    this.buf[this.len++] = (v >>> 8) & 0xff
    this.buf[this.len++] = (v >>> 16) & 0xff
    this.buf[this.len++] = (v >>> 24) & 0xff
  }

  bytes(b: Uint8Array): void {
    this.fit(b.length)
    this.buf.set(b, this.len)
    this.len += b.length
  }

  take(): Uint8Array {
    return this.buf.slice(0, this.len)
  }
}

const LOCAL_SIG = 0x04034b50
const CENTRAL_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50
/** 2.0 — the version that defines "stored" and is what every reader expects to see. */
const VERSION = 20
/** Bit 11: file names (and comments) are UTF-8. Without it a reader is entitled to decode
 *  `café.md` as CP437 — and widget paths come from users, not from us. */
const UTF8_FLAG = 0x0800

/** One entry as it goes on the wire: a name, the bytes to store, and how. */
interface PreparedEntry {
  name: Uint8Array
  /** What the reader gets back — its length is the UNCOMPRESSED size. */
  size: number
  crc: number
  /** What is actually written (identical to the source bytes when stored). */
  body: Uint8Array
  /** 0 = stored, 8 = deflate. */
  method: number
}

/** Write the local headers, bodies, central directory and EOCD. The only part of
 *  the format that cares whether an entry was compressed is `method`. */
function writeArchive(prepared: readonly PreparedEntry[], at: Date): Uint8Array {
  const stamp = dosStamp(at)
  const out = new ByteSink()
  const central: { entry: PreparedEntry; offset: number }[] = []

  for (const entry of prepared) {
    const offset = out.length

    out.u32(LOCAL_SIG)
    out.u16(VERSION)
    out.u16(UTF8_FLAG)
    out.u16(entry.method)
    out.u16(stamp.time)
    out.u16(stamp.date)
    out.u32(entry.crc)
    out.u32(entry.body.length) // compressed size — identical when stored
    out.u32(entry.size)
    out.u16(entry.name.length)
    out.u16(0) // no extra field
    out.bytes(entry.name)
    out.bytes(entry.body)

    central.push({ entry, offset })
  }

  const centralStart = out.length
  for (const { entry, offset } of central) {
    out.u32(CENTRAL_SIG)
    out.u16(VERSION) // version made by
    out.u16(VERSION) // version needed
    out.u16(UTF8_FLAG)
    out.u16(entry.method)
    out.u16(stamp.time)
    out.u16(stamp.date)
    out.u32(entry.crc)
    out.u32(entry.body.length)
    out.u32(entry.size)
    out.u16(entry.name.length)
    out.u16(0) // extra
    out.u16(0) // comment
    out.u16(0) // disk number start
    out.u16(0) // internal attributes
    out.u32(0) // external attributes
    out.u32(offset)
    out.bytes(entry.name)
  }
  const centralSize = out.length - centralStart

  out.u32(EOCD_SIG)
  out.u16(0) // this disk
  out.u16(0) // disk with the central directory
  out.u16(central.length)
  out.u16(central.length)
  out.u32(centralSize)
  out.u32(centralStart)
  out.u16(0) // no archive comment

  return out.take()
}

/** The archive-relative name of an entry, with the single top-level folder applied. */
function entryName(prefix: string, path: string): Uint8Array {
  return new TextEncoder().encode(`${prefix}${path}`)
}

function archivePrefix(prefix?: string): string {
  return prefix ? `${prefix.replace(/\/+$/, '')}/` : ''
}

/**
 * Build a zip archive from text entries.
 *
 * `prefix`, when given, becomes a single top-level folder inside the archive — so
 * extracting `my-widget.zip` produces `my-widget/index.js` rather than spraying loose
 * files into whatever directory the user happened to be in.
 */
export function zipTextFiles(entries: readonly ZipEntry[], opts: { prefix?: string; at?: Date } = {}): Uint8Array {
  const encoder = new TextEncoder()
  const prefix = archivePrefix(opts.prefix)
  const prepared = entries.map((entry): PreparedEntry => {
    const data = entry.data ?? encoder.encode(entry.text)
    return { name: entryName(prefix, entry.path), size: data.length, crc: crc32(data), body: data, method: 0 }
  })
  return writeArchive(prepared, opts.at ?? new Date())
}

/** Raw DEFLATE of a byte run, or null where the platform has no 'deflate-raw'
 *  (older Safari, and any environment without CompressionStream). */
async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

/**
 * The same archive, DEFLATED.
 *
 * A widget's source tree is at most MAX_TREE_CHARS and downloads fine stored, which
 * is why zipTextFiles stays sync and dependency-free. A SCREEN bundle is a different
 * animal: every widget on it, every version of each, and every conversation that
 * produced them — tens of megabytes of text that compresses roughly eight-fold. That
 * is the difference between a file someone can send and one they cannot.
 *
 * Per entry, the smaller of the two wins: deflate makes already-compact bodies (a
 * two-line JSON, an empty file) slightly bigger, and there is no reason to pay that.
 * Where 'deflate-raw' is unavailable every entry simply stays stored — a valid,
 * readable, larger archive, which is a better failure than none at all.
 */
export async function zipTextFilesDeflated(
  entries: readonly ZipEntry[],
  opts: { prefix?: string; at?: Date } = {}
): Promise<Uint8Array> {
  const encoder = new TextEncoder()
  const prefix = archivePrefix(opts.prefix)
  const prepared = await Promise.all(
    entries.map(async (entry): Promise<PreparedEntry> => {
      const data = encoder.encode(entry.text)
      const base = { name: entryName(prefix, entry.path), size: data.length, crc: crc32(data) }
      const packed = data.length ? await deflateRaw(data) : null
      return packed && packed.length < data.length
        ? { ...base, body: packed, method: 8 }
        : { ...base, body: data, method: 0 }
    })
  )
  return writeArchive(prepared, opts.at ?? new Date())
}

// ---------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------

/** Names a reader must skip: directory markers, and the metadata macOS sprays into
 *  an archive when someone re-zips an extracted folder from Finder. */
function isNoiseEntry(name: string): boolean {
  return name.endsWith('/')
    || name.startsWith('__MACOSX/')
    || name.includes('/__MACOSX/')
    || name === '.DS_Store'
    || name.endsWith('/.DS_Store')
    || name.split('/').some((seg) => seg.startsWith('._'))
}

/** Raw INFLATE, or null where the platform has no 'deflate-raw' decompressor. */
async function inflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return null
  }
}

export interface UnzipLimits {
  /** Refuse an archive with more entries than this. */
  maxEntries?: number
  /** Refuse once the DECOMPRESSED total passes this, which is the number a zip bomb
   *  inflates and the byte count that would land in the user's storage. */
  maxBytes?: number
}

export class ZipReadError extends Error {}

/**
 * Read a zip archive back into text entries.
 *
 * The counterpart to the writer, and deliberately more permissive than it: what comes
 * back in is not necessarily what we wrote out. A user who extracts a bundle, edits a
 * widget's source and re-zips the folder produces DEFLATED entries, directory records
 * and (on macOS) a `__MACOSX` shadow tree — an archive we must read as happily as our
 * own, because "edit the files and put them back" is the entire point of shipping a
 * folder rather than a blob.
 *
 * Reads through the CENTRAL DIRECTORY rather than by scanning for local headers: the
 * central directory is the authoritative index, and it carries correct sizes even for
 * entries whose local header defers them to a data descriptor (bit 3), which is what
 * streaming zip writers emit.
 *
 * Not supported: Zip64 (>65535 entries or >4GB), encryption, and multi-disk archives —
 * each is rejected by name instead of being half-read into something plausible.
 */
export async function unzipTextFiles(bytes: Uint8Array, limits: UnzipLimits = {}): Promise<ZipEntry[]> {
  const maxEntries = limits.maxEntries ?? 10_000
  const maxBytes = limits.maxBytes ?? 128 * 1024 * 1024
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  // The EOCD is the last 22 bytes unless the archive carries a comment, so scan back
  // over the largest a comment can be (0xFFFF) for the signature.
  let eocd = -1
  const floor = Math.max(0, bytes.length - 22 - 0xffff)
  for (let p = bytes.length - 22; p >= floor; p--) {
    if (dv.getUint32(p, true) === EOCD_SIG) {
      eocd = p
      break
    }
  }
  if (eocd < 0) throw new ZipReadError('Not a zip archive.')

  const count = dv.getUint16(eocd + 10, true)
  const centralStart = dv.getUint32(eocd + 16, true)
  if (count === 0xffff || centralStart === 0xffffffff) {
    throw new ZipReadError('Zip64 archives are not supported.')
  }
  if (count > maxEntries) throw new ZipReadError(`That archive holds ${count} files (limit ${maxEntries}).`)

  const decoder = new TextDecoder()
  const out: ZipEntry[] = []
  let total = 0
  let p = centralStart

  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CENTRAL_SIG) {
      throw new ZipReadError('That archive is damaged (bad central directory).')
    }
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const compressedSize = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const localAt = dv.getUint32(p + 42, true)
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    p += 46 + nameLen + extraLen + commentLen

    if (isNoiseEntry(name)) continue
    // Bit 0 is the (weak, legacy) password flag. A body we cannot decrypt would
    // otherwise be handed back as binary noise pretending to be source.
    if (flags & 0x0001) throw new ZipReadError(`“${name}” is encrypted.`)
    if (method !== 0 && method !== 8) throw new ZipReadError(`“${name}” uses an unsupported compression method.`)

    // Cheap early-out on the DECLARED size, before doing any work for this entry.
    if (total + size > maxBytes) throw new ZipReadError('That archive is too large to open.')

    // The local header's own name/extra lengths locate the body — an entry's extra
    // field routinely differs between the local header and the central directory.
    if (localAt + 30 > bytes.length || dv.getUint32(localAt, true) !== LOCAL_SIG) {
      throw new ZipReadError('That archive is damaged (bad file header).')
    }
    const dataAt = localAt + 30 + dv.getUint16(localAt + 26, true) + dv.getUint16(localAt + 28, true)
    if (dataAt + compressedSize > bytes.length) throw new ZipReadError('That archive is truncated.')
    const body = bytes.subarray(dataAt, dataAt + compressedSize)

    let data: Uint8Array
    if (method === 0) {
      data = body
    } else {
      const inflated = await inflateRaw(body)
      if (!inflated) throw new ZipReadError('This browser cannot read compressed zip archives.')
      data = inflated
    }
    // …and again on what it ACTUALLY unpacked to. The header's size field is a claim by
    // whoever wrote the file, and a zip bomb's claim is the part that is false.
    total += data.length
    if (total > maxBytes) throw new ZipReadError('That archive is too large to open.')
    out.push({ path: name, text: decoder.decode(data) })
  }

  return out
}

/**
 * Strip the single top-level folder every archive we write is wrapped in.
 *
 * Extracting and re-zipping moves that folder around — Finder's "Compress" on the
 * extracted folder reproduces it, while selecting its CONTENTS and compressing those
 * does not — so the reader must recognise both rather than making the user guess
 * which gesture produced a readable file. A shared prefix is only dropped when EVERY
 * entry has it.
 */
export function stripCommonPrefix(entries: readonly ZipEntry[]): ZipEntry[] {
  const first = entries[0]?.path.split('/')[0]
  if (!first || !entries.every((e) => e.path.startsWith(`${first}/`))) return [...entries]
  return entries.map((e) => ({ ...e, path: e.path.slice(first.length + 1) }))
}

/**
 * A filesystem-safe folder/file stem from a widget title.
 *
 * Deliberately conservative — the result names a folder inside an archive the user will
 * extract, so it stays ASCII, lowercase and hyphenated rather than trying to preserve a
 * title that may contain slashes, quotes or emoji.
 */
export function zipSlug(title: string, fallback = 'widget'): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || fallback
}

// The text of a legacy Word 97–2003 document (.doc), for a read-only preview and for wires.
// Nothing in the browser lays a .doc out, but its text is recoverable: the file is an OLE2
// compound file (read with SheetJS's CFB, already shipped for spreadsheets) whose
// WordDocument stream holds the characters and whose table stream's piece table (the Clx)
// says where each run of them lives — 8-bit cp1252 or UTF-16. [MS-DOC] 2.4.1.

interface CfbEntry { content?: Uint8Array | number[] }
interface CfbApi { read: (data: Uint8Array, opts: { type: 'array' }) => unknown; find: (cfb: unknown, path: string) => CfbEntry | null }

function stream(cfb: CfbApi, file: unknown, name: string): Uint8Array | null {
  const content = cfb.find(file, name)?.content
  return content ? (content instanceof Uint8Array ? content : Uint8Array.from(content)) : null
}

/** Word's in-text control marks, folded into plain text: field instructions dropped (the
 *  result kept), cell/row marks as tabs/newlines, everything else unprintable removed. */
function clean(raw: string): string {
  let out = ''
  let depth = 0 // inside a field's instruction (between 0x13 and 0x14)
  for (const ch of raw) {
    const c = ch.charCodeAt(0)
    if (c === 0x13) { depth++; continue }
    if (c === 0x14) { depth = Math.max(0, depth - 1); continue }
    if (c === 0x15) { depth = Math.max(0, depth - 1); continue }
    if (depth) continue
    if (c === 0x0d || c === 0x0b || c === 0x0c) out += '\n'
    else if (c === 0x07) out += '\t'
    else if (c === 0x09 || c >= 0x20) out += ch
  }
  return out.replace(/\t\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export async function docText(buffer: ArrayBuffer): Promise<string> {
  const { CFB } = await import('xlsx') as unknown as { CFB: CfbApi }
  const file = CFB.read(new Uint8Array(buffer), { type: 'array' })
  const word = stream(CFB, file, 'WordDocument')
  if (!word || word.length < 0x1aa) throw new Error('not a Word document')
  const w = new DataView(word.buffer, word.byteOffset, word.byteLength)
  if (w.getUint16(0, true) !== 0xa5ec) throw new Error('not a Word document')
  // FibBase.fWhichTblStm picks the table stream; FibRgFcLcb97 locates the Clx in it.
  const table = stream(CFB, file, (w.getUint16(0x0a, true) & 0x0200) ? '1Table' : '0Table')
  const fcClx = w.getUint32(0x01a2, true)
  const lcbClx = w.getUint32(0x01a6, true)
  if (!table || fcClx + lcbClx > table.length) throw new Error('unreadable Word document')
  const t = new DataView(table.buffer, table.byteOffset, table.byteLength)

  // Skip the Prc entries (0x01) to the Pcdt (0x02) and its PlcPcd.
  let p = fcClx
  const end = fcClx + lcbClx
  while (p < end && table[p] === 0x01) p += 3 + t.getInt16(p + 1, true)
  if (table[p] !== 0x02) throw new Error('unreadable Word document')
  const lcb = t.getUint32(p + 1, true)
  const plc = p + 5
  const pieces = Math.floor((lcb - 4) / 12)

  const cp1252 = new TextDecoder('windows-1252')
  const utf16 = new TextDecoder('utf-16le')
  let raw = ''
  for (let i = 0; i < pieces; i++) {
    const cpStart = t.getUint32(plc + i * 4, true)
    const cpEnd = t.getUint32(plc + (i + 1) * 4, true)
    const fcField = t.getUint32(plc + (pieces + 1) * 4 + i * 8 + 2, true)
    const count = cpEnd - cpStart
    if (count <= 0) continue
    const compressed = (fcField & 0x40000000) !== 0
    const fc = fcField & 0x3fffffff
    raw += compressed
      ? cp1252.decode(word.subarray(fc / 2, fc / 2 + count))
      : utf16.decode(word.subarray(fc, fc + count * 2))
  }
  return clean(raw)
}

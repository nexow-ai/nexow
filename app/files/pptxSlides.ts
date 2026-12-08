// A PowerPoint deck (.pptx) read as what a preview needs: each slide's title, its text
// paragraphs and its pictures, in the deck's order. Not a renderer — layouts, themes and
// positions are ignored — but enough to read a deck on the canvas and to hand its text to
// wired widgets (~/files/fileContent). OOXML is a zip; ~/files/docxInspect reads it.
import { zipBytes, zipEntries, zipText } from './docxInspect'

export interface Slide {
  title: string
  paragraphs: string[]
  images: { mime: string; bytes: Uint8Array }[]
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp'
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
}

/** Id → target of a .rels part. */
function relTargets(rels: string | null): Map<string, { type: string; target: string }> {
  const out = new Map<string, { type: string; target: string }>()
  for (const m of (rels ?? '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1]
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1]
    const type = /\bType="([^"]+)"/.exec(m[0])?.[1] ?? ''
    if (id && target) out.set(id, { type, target })
  }
  return out
}

/** `ppt/slides/` + `../media/a.png` → `ppt/media/a.png`. */
function resolvePath(dir: string, target: string): string {
  const parts = dir.split('/').filter(Boolean)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

function paragraphs(xml: string): string[] {
  const out: string[] = []
  for (const p of xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\s[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const body = p[1] ?? p[2] ?? ''
    const text = [...body.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => decodeXml(t[1]!)).join('').trim()
    if (text) out.push(text)
  }
  return out
}

async function readSlide(bytes: Uint8Array, entries: ReturnType<typeof zipEntries>, path: string): Promise<Slide> {
  const xml = (await zipText(bytes, entries, path)) ?? ''
  let title = ''
  const body: string[] = []
  // One shape at a time, so the title placeholder's text is told apart from the body's.
  for (const sp of xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
    const shape = sp[1]!
    const lines = paragraphs(shape)
    if (!title && /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(shape)) title = lines.join(' ')
    else body.push(...lines)
  }
  const dir = path.slice(0, path.lastIndexOf('/'))
  const rels = relTargets(await zipText(bytes, entries, `${dir}/_rels/${path.slice(dir.length + 1)}.rels`))
  const images: Slide['images'] = []
  for (const m of xml.matchAll(/<a:blip\b[^>]*r:embed="([^"]+)"/g)) {
    const rel = rels.get(m[1]!)
    if (!rel || !rel.type.endsWith('/image')) continue
    const media = resolvePath(dir, rel.target)
    const mime = IMAGE_MIME[media.split('.').pop()!.toLowerCase()]
    const data = mime ? await zipBytes(bytes, entries, media) : null
    if (data && mime) images.push({ mime, bytes: data })
  }
  return { title, paragraphs: body, images }
}

/** The deck's slides in order. Throws when the bytes are not a .pptx. */
export async function readPptx(buffer: ArrayBuffer): Promise<Slide[]> {
  const bytes = new Uint8Array(buffer)
  const entries = zipEntries(bytes)
  const presentation = await zipText(bytes, entries, 'ppt/presentation.xml')
  if (!presentation) throw new Error('not a PowerPoint deck')
  const rels = relTargets(await zipText(bytes, entries, 'ppt/_rels/presentation.xml.rels'))
  const paths = [...presentation.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)]
    .map((m) => rels.get(m[1]!)?.target)
    .filter((t): t is string => !!t)
    .map((t) => resolvePath('ppt', t))
  return Promise.all(paths.map((p) => readSlide(bytes, entries, p)))
}

/** A deck's text, slide by slide — what its wires and the AI see of it. */
export function slidesText(slides: Slide[]): string {
  return slides
    .map((s, i) => [`Slide ${i + 1}${s.title ? `: ${s.title}` : ''}`, ...s.paragraphs].join('\n'))
    .join('\n\n')
}

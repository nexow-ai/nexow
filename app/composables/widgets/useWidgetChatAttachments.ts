// useWidgetChatAttachments — the files staged on the widget creator's composer,
// waiting to ride the next turn: a screenshot to copy, a PDF spec, a markdown brief.
//
// Staging is shared per widget id (like the thread itself) so it survives the prompt
// panel unmounting — a build flips the box to the running widget, and the files the
// user picked before that must still be there when they toggle back.
//
// Only the STAGED copy holds bytes. Once a turn is sent, the message keeps just the
// metadata (WidgetChatAttachment): the widget record is replicated per-entity to the
// cloud, and a base64 screenshot in the chat thread would be re-uploaded on every
// later edit of that widget, forever.
//
// Images are downscaled before staging. Anthropic sees no extra detail past ~1568px
// on the long edge, and the request body cap is shared with the code and venue docs
// — so a 12MP phone screenshot becomes ~200KB instead of blowing the whole budget.

import { computed } from 'vue'
import { getActiveVersion, type WidgetChatAttachment } from '~/widgets/db'
import { isSpreadsheetFile, spreadsheetToCsv, SPREADSHEET_ACCEPT } from '~/utils/widgets/spreadsheet'
import { assetKindOf, findAsset, assetPathFor, assetFiles, type AssetPointer } from '~/widgets/assets'
import { putAsset } from '~/widgets/assetStore'
import { commitAssetChange } from '~/widgets/assetCommit'
import { versionFiles } from '~/widgets/files'
import { isCloudMode } from '~/sync/mode'
import { drainWidgetWrites } from '~/composables/widgets/useAutomationsMigration'

/** A staged file: the persisted metadata plus the bytes for the request. */
export interface StagedAttachment extends WidgetChatAttachment {
  /** Base64 payload WITHOUT the `data:…;base64,` prefix (image / pdf kinds; a video's
   *  poster frame). */
  data: string
  /** Data URL, for the composer's thumbnail preview (image kind, a video's poster). */
  url?: string
  /** Decoded text (text kind) — inlined into the turn as a text block. */
  text?: string
  /** The picked file itself, when a widget can HOLD it (image, video, PDF, Word, Excel):
   *  on send it is saved into the widget's own files (saveAttachmentsToWidget) so the
   *  build can show it. Client memory only, like the rest of the staged bytes. */
  file?: File
}

/** Why a picked file was refused — the component turns these into toasts. */
export type AttachmentRejectReason = 'unsupported' | 'tooLarge' | 'tooMany' | 'readFailed'

export interface AttachResult {
  accepted: StagedAttachment[]
  rejected: { name: string; reason: AttachmentRejectReason }[]
}

/** At most this many files ride one turn — enough for "here are the two screens",
 *  small enough that the model isn't drowned in context. */
export const MAX_ATTACHMENTS = 4
/** Per-file ceiling on the ENCODED payload. A PDF near this is ~30 dense pages. */
const MAX_FILE_BASE64 = 1_500_000
/** Ceiling on all staged payloads together — sized against the codegen body cap
 *  (MAX_BODY_BYTES.codegen), which also has to fit the code and the venue briefs. */
const MAX_TOTAL_BASE64 = 2_000_000
/** Decoded text attachments (md/txt/csv/xlsx) are inlined, so cap the characters —
 *  across the whole turn, not per file, because four files each under a per-file cap
 *  is the same prompt to the model as one file over it.
 *
 *  400k characters is ~100k tokens: half of the 200k-token window the default build
 *  model has, leaving the other half for the widget's own source, the venue briefs and
 *  the reply. Raised from a flat 100k per file (#117) — that number truncated an
 *  imported dataset silently, at a quarter of what the turn could actually carry.
 *  The server's own copy of this contract is FIELD_CAPS.text. */
export const MAX_TEXT_CHARS = 400_000
/** Long-edge ceiling for staged images (Anthropic's effective resolution limit). */
const MAX_IMAGE_EDGE = 1568

/** File pickers the "+" popover opens, and what each accepts. */
export const ATTACHMENT_ACCEPT = {
  image: 'image/png,image/jpeg,image/gif,image/webp',
  pdf: 'application/pdf',
  text: '.md,.markdown,.txt,.csv,text/markdown,text/plain,text/csv',
  sheet: SPREADSHEET_ACCEPT,
  word: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  video: 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v'
} as const

export type AttachmentPicker = keyof typeof ATTACHMENT_ACCEPT

let _uid = 0
function attachmentId(): string {
  const c: { randomUUID?: () => string } | undefined = typeof crypto !== 'undefined' ? crypto : undefined
  return c?.randomUUID ? c.randomUUID() : `att-${Date.now()}-${++_uid}`
}

/** Classify a picked file. Anything else is refused rather than sent blind — the
 *  model can't read a .docx or a .zip, and a silent no-op reads as a bug.
 *  Spreadsheets never reach this: addFiles converts them to CSV text first. */
function kindOf(file: File): WidgetChatAttachment['kind'] | null {
  const type = file.type.toLowerCase()
  const name = file.name.toLowerCase()
  if (type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/.test(name)) return 'video'
  if (type.startsWith('image/')) return 'image'
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (type.startsWith('text/') || /\.(md|markdown|txt|csv|json)$/.test(name)) return 'text'
  return null
}

function isDocxFile(file: File): boolean {
  return /\.docx$/i.test(file.name)
    || file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}

/** A Word document's text, for the model (it can't read .docx bytes). The file itself is
 *  saved into the widget on send, where the Word viewer shows it faithfully. */
async function docxToText(file: File): Promise<string> {
  const mammoth = await import('mammoth')
  const { value } = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
  return value
}

/** A video's poster frame (JPEG data URL, long edge ≤ MAX_IMAGE_EDGE) and its shape — what
 *  the model sees of a video, since it cannot watch one. Null when this browser can't
 *  decode the file; the video is still saved into the widget. */
async function videoPoster(file: File): Promise<{ url: string; seconds: number; width: number; height: number } | null> {
  if (typeof document === 'undefined') return null
  const src = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  const once = (ev: string) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), 8000)
    video.addEventListener(ev, () => { clearTimeout(timer); resolve() }, { once: true })
    video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('decode failed')) }, { once: true })
  })
  try {
    video.src = src
    await once('loadeddata')
    const seconds = Number.isFinite(video.duration) ? video.duration : 0
    video.currentTime = Math.min(1, seconds / 2)
    await once('seeked')
    const w = video.videoWidth
    const h = video.videoHeight
    if (!w || !h) return null
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    return { url: canvas.toDataURL('image/jpeg', 0.8), seconds, width: w, height: h }
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    URL.revokeObjectURL(src)
  }
}

function readFile(file: File, as: 'dataURL' | 'text'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'))
    if (as === 'dataURL') reader.readAsDataURL(file)
    else reader.readAsText(file)
  })
}

/** Split a `data:<media>;base64,<payload>` URL into its two halves. */
function splitDataUrl(url: string): { mediaType: string; data: string } {
  const comma = url.indexOf(',')
  if (comma < 0) return { mediaType: '', data: url }
  const header = url.slice(0, comma)
  return { mediaType: header.slice(5).split(';')[0] ?? '', data: url.slice(comma + 1) }
}

/**
 * Shrink an image to MAX_IMAGE_EDGE on its long edge and re-encode as JPEG. Images
 * already within the limit are left byte-identical (re-encoding a small PNG would
 * only lose its transparency for nothing). Falls back to the original data URL if
 * the browser can't decode it — a refusal here would be worse than a big upload.
 */
async function downscaleImage(url: string, mediaType: string): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return url
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = url
    })
    const long = Math.max(img.naturalWidth, img.naturalHeight)
    if (!long || long <= MAX_IMAGE_EDGE) return url
    const scale = MAX_IMAGE_EDGE / long
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return url
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    // JPEG for photos/screenshots; keep PNG when the source had an alpha channel,
    // because flattening a transparent mock onto black reads as a broken upload.
    const out = canvas.toDataURL(mediaType === 'image/png' ? 'image/png' : 'image/jpeg', 0.85)
    return out.length < url.length ? out : url
  } catch {
    return url
  }
}

export function useWidgetChatAttachments(widgetId: string | (() => string)) {
  const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
  // widgetId -> staged files. One shared map (not one key per widget) so the state
  // stays inspectable and a widget deletion can drop its entry wholesale.
  const all = useState<Record<string, StagedAttachment[]>>('nexow:widget-chat-attachments', () => ({}))

  const staged = computed<StagedAttachment[]>(() => all.value[id()] ?? [])

  function set(next: StagedAttachment[]): void {
    all.value = { ...all.value, [id()]: next }
  }

  /** Read, validate and stage a picked file set. Never throws: each file is either
   *  accepted or reported with a reason, so one bad pick can't drop the rest. */
  async function addFiles(files: FileList | File[]): Promise<AttachResult> {
    const result: AttachResult = { accepted: [], rejected: [] }
    let current = staged.value.slice()
    let total = current.reduce((n, a) => n + (a.data?.length ?? a.text?.length ?? 0), 0)
    // Inlined text has its own budget on top of `total` (which is sized for base64,
    // ~50x denser per token than prose) — see MAX_TEXT_CHARS.
    let textRoom = MAX_TEXT_CHARS - current.reduce((n, a) => n + (a.text?.length ?? 0), 0)

    for (const file of Array.from(files)) {
      if (current.length >= MAX_ATTACHMENTS) {
        result.rejected.push({ name: file.name, reason: 'tooMany' })
        continue
      }
      const sheet = isSpreadsheetFile(file)
      const docx = !sheet && isDocxFile(file)
      const kind = sheet || docx ? 'text' : kindOf(file)
      if (!kind) {
        result.rejected.push({ name: file.name, reason: 'unsupported' })
        continue
      }
      // Kept for saving into the widget's files on send — only formats a widget can hold.
      const keep = assetKindOf(file) ? { file } : {}
      try {
        let att: StagedAttachment
        if (kind === 'video') {
          const poster = await videoPoster(file)
          const data = poster ? splitDataUrl(poster.url).data : ''
          if (data.length > MAX_FILE_BASE64) {
            result.rejected.push({ name: file.name, reason: 'tooLarge' })
            continue
          }
          att = {
            id: attachmentId(),
            kind,
            name: file.name,
            mediaType: file.type || 'video/mp4',
            size: file.size,
            data,
            url: poster?.url,
            text: poster
              ? `A video, ${Math.round(poster.seconds)} s long, ${poster.width}×${poster.height}. The image above is a frame from it.`
              : 'A video (this browser could not read a frame from it).',
            ...keep
          }
        } else if (docx) {
          const body = await docxToText(file)
          if (textRoom <= 0) {
            result.rejected.push({ name: file.name, reason: 'tooLarge' })
            continue
          }
          att = {
            id: attachmentId(),
            kind,
            name: file.name,
            mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: file.size,
            data: '',
            text: body.length > textRoom ? `${body.slice(0, textRoom)}\n[truncated]` : body,
            ...keep
          }
        } else if (sheet) {
          // A workbook becomes plain CSV text — from here on it is
          // indistinguishable from a picked .csv, chips and blocks included.
          const csv = await spreadsheetToCsv(file)
          if (textRoom <= 0) {
            result.rejected.push({ name: file.name, reason: 'tooLarge' })
            continue
          }
          const text = csv.length > textRoom
            ? `${csv.slice(0, textRoom)}\n[truncated]`
            : csv
          att = {
            id: attachmentId(),
            kind,
            name: file.name,
            mediaType: 'text/csv',
            size: file.size,
            data: '',
            text,
            ...keep
          }
        } else if (kind === 'text') {
          if (textRoom <= 0) {
            result.rejected.push({ name: file.name, reason: 'tooLarge' })
            continue
          }
          const text = (await readFile(file, 'text')).slice(0, textRoom)
          att = {
            id: attachmentId(),
            kind,
            name: file.name,
            mediaType: file.type || 'text/plain',
            size: file.size,
            data: '',
            text,
            ...keep
          }
        } else {
          let url = await readFile(file, 'dataURL')
          if (kind === 'image') url = await downscaleImage(url, file.type || 'image/png')
          const { mediaType, data } = splitDataUrl(url)
          if (data.length > MAX_FILE_BASE64) {
            result.rejected.push({ name: file.name, reason: 'tooLarge' })
            continue
          }
          att = {
            id: attachmentId(),
            kind,
            name: file.name,
            mediaType: mediaType || file.type || (kind === 'pdf' ? 'application/pdf' : 'image/png'),
            size: file.size,
            data,
            url: kind === 'image' ? url : undefined,
            ...keep
          }
        }
        const weight = att.data.length + (att.kind === 'text' ? (att.text?.length ?? 0) : 0)
        if (total + weight > MAX_TOTAL_BASE64) {
          result.rejected.push({ name: file.name, reason: 'tooLarge' })
          continue
        }
        total += weight
        if (att.kind === 'text') textRoom -= att.text?.length ?? 0
        current = [...current, att]
        result.accepted.push(att)
      } catch {
        result.rejected.push({ name: file.name, reason: 'readFailed' })
      }
    }

    if (result.accepted.length) set(current)
    return result
  }

  function remove(attachmentId: string): void {
    set(staged.value.filter((a) => a.id !== attachmentId))
  }

  function clear(): void {
    if (!all.value[id()]) return
    const { [id()]: _dropped, ...rest } = all.value
    all.value = rest
  }

  /** Put a previously staged set back (a queued prompt's files, when its turn comes). */
  function restage(list: StagedAttachment[]): void {
    all.value = { ...all.value, [id()]: list.slice() }
  }

  return { staged, addFiles, remove, clear, restage }
}

/** Strip a staged file down to what the chat transcript persists (no bytes). */
export function toChatAttachment(a: StagedAttachment): WidgetChatAttachment {
  return { id: a.id, kind: a.kind, name: a.name, mediaType: a.mediaType, size: a.size, ...(a.assetPath ? { assetPath: a.assetPath } : {}) }
}

/**
 * Save the staged files a widget can HOLD (images, video, PDF, Word, Excel) into the
 * widget's own files, as ONE version on the running version, and stamp each with where it
 * landed (`assetPath`).
 *
 * Runs before the turn reads its base, so the build sees the pointers in its tree and can
 * show the files (ctx.embed.file / ctx.files); the build's commit then keeps them (head
 * wins for pointers — ~/widgets/assets). On an empty widget the version gets the File
 * widget's one-line viewer as its entry, so it shows the file even before the build lands.
 *
 * Never throws: a file that can't be stored (signed out, storage not migrated yet) still
 * rides the turn to the model exactly as before — it just isn't kept. A retried turn
 * re-sends the same bytes: the store dedupes them by hash, and a file already in the tree
 * byte for byte is recognised rather than committed twice.
 */
export async function saveAttachmentsToWidget(
  widgetId: string,
  list: StagedAttachment[]
): Promise<{ saved: StagedAttachment[]; failed: string[] }> {
  const holdable = list.filter((a) => a.file && !a.assetPath)
  if (!holdable.length) return { saved: list, failed: [] }
  const head = await getActiveVersion(widgetId)
  const tree = head ? versionFiles(head) : []
  const failed: string[] = []
  const put: { path: string; pointer: AssetPointer; id: string }[] = []
  for (const a of holdable) {
    try {
      const pointer = await putAsset(a.file!, { name: a.name })
      // Same name as a file the widget already holds → a new version of THAT file.
      const sameName = assetFiles(tree).find((x) => x.pointer.name === pointer.name)
      put.push({ path: sameName?.path ?? assetPathFor(pointer.name, pointer.ext, pointer.sha256), pointer, id: a.id })
    } catch {
      failed.push(a.name)
    }
  }
  const landed = new Map<string, string>()
  if (put.length) {
    const result = await commitAssetChange(widgetId, { put: put.map(({ path, pointer }) => ({ path, pointer })) }).catch(() => null)
    for (const p of put) {
      // Committed now, or already there byte for byte (a retry): either way the file is in.
      const inTree = result?.files ?? tree
      const there = findAsset(inTree, p.path)
      if (there && there.pointer.sha256 === p.pointer.sha256) landed.set(p.id, there.displayPath)
      else failed.push(p.pointer.name)
    }
  }
  // A platform build commits SERVER-side, where "head wins" reads the head from the
  // database: the version holding these pointers must be there before the build lands, or
  // the build's commit would drop them. Bounded — the outbox usually drains in a beat.
  if (landed.size && isCloudMode()) await drainWidgetWrites([widgetId]).catch(() => false)
  const saved = list.map((a) => (landed.has(a.id) ? { ...a, assetPath: landed.get(a.id) } : a))
  return { saved, failed }
}

/**
 * Anthropic content blocks for a staged set — images and PDFs as native blocks,
 * text files inlined with a filename header so the model can cite them. Emitted
 * BEFORE the turn's text block: the API reads media best when it precedes the
 * instruction that refers to it.
 */
export function attachmentBlocks(list: StagedAttachment[]): unknown[] {
  const blocks: unknown[] = []
  for (const a of list) {
    if (a.kind === 'image' && a.data) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType || 'image/png', data: a.data } })
    } else if (a.kind === 'pdf' && a.data) {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data } })
    } else if (a.kind === 'video') {
      if (a.data) blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: a.data } })
      blocks.push({ type: 'text', text: `Attached video ${a.name} (${a.mediaType}): ${a.text ?? ''}` })
    } else if (a.text) {
      blocks.push({ type: 'text', text: `Attached file ${a.name} (${a.mediaType}):\n${a.text}` })
    }
    // Where the file now lives in the widget, so the build can SHOW it rather than retype
    // it: the pointer is in the tree the model edits, but the model can't open it.
    if (a.assetPath) {
      blocks.push({
        type: 'text',
        text: `${a.name} is saved in this widget as "${a.assetPath}" (the file "${a.assetPath}.json" in the tree is its pointer — never write it). `
          + `Show it with ctx.embed.file("${a.assetPath}") or ctx.files.open("${a.assetPath}"); read its bytes with ctx.files.read("${a.assetPath}").`
      })
    }
  }
  return blocks
}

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
import type { WidgetChatAttachment } from '~/widgets/db'
import { isSpreadsheetFile, spreadsheetToCsv, SPREADSHEET_ACCEPT } from '~/utils/widgets/spreadsheet'

/** A staged file: the persisted metadata plus the bytes for the request. */
export interface StagedAttachment extends WidgetChatAttachment {
  /** Base64 payload WITHOUT the `data:…;base64,` prefix (image / pdf kinds). */
  data: string
  /** Data URL, for the composer's thumbnail preview (image kind). */
  url?: string
  /** Decoded text (text kind) — inlined into the turn as a text block. */
  text?: string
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
  sheet: SPREADSHEET_ACCEPT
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
  if (type.startsWith('image/')) return 'image'
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (type.startsWith('text/') || /\.(md|markdown|txt|csv|json)$/.test(name)) return 'text'
  return null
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
      const kind = sheet ? 'text' : kindOf(file)
      if (!kind) {
        result.rejected.push({ name: file.name, reason: 'unsupported' })
        continue
      }
      try {
        let att: StagedAttachment
        if (sheet) {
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
            text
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
            text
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
            url: kind === 'image' ? url : undefined
          }
        }
        const weight = att.data.length || (att.text?.length ?? 0)
        if (total + weight > MAX_TOTAL_BASE64) {
          result.rejected.push({ name: file.name, reason: 'tooLarge' })
          continue
        }
        total += weight
        textRoom -= att.text?.length ?? 0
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
  return { id: a.id, kind: a.kind, name: a.name, mediaType: a.mediaType, size: a.size }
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
    } else if (a.text) {
      blocks.push({ type: 'text', text: `Attached file ${a.name} (${a.mediaType}):\n${a.text}` })
    }
  }
  return blocks
}

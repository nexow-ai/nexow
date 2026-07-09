// Copilot chat state — a MOCK assistant that always replies "Coming soon". The UI
// is the real deliverable (built from Nuxt UI's Chat components in CopilotPanel);
// there is no server round-trip, which also keeps the local-first invariant intact
// (nothing leaves the browser). State is module-shared via useState so the header
// button, the widget context menu ("Send image / data to Copilot") and the panel
// all talk to one conversation. Messages live in memory only (a mock — no reason to
// persist a transcript), while the panel open flag is persisted in useCopilotPanel.
import { getWidgetState } from '~/widgets/db'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { notify } from '~/utils/notify'

export type CopilotStatus = 'ready' | 'submitted' | 'streaming' | 'error'

export interface CopilotAttachment {
  id: string
  kind: 'image' | 'data'
  /** Display name / filename (e.g. "btc-chart.png"). */
  name: string
  mediaType: string
  /** Data URL — the <img> src for images, or the downloadable blob for data. */
  url: string
  /** Raw text for data attachments (JSON/CSV), used for the inline preview. */
  text?: string
  /** Approximate byte size, for the "· 1.2 KB" hint. */
  size?: number
  /** Where it came from, e.g. the widget title. */
  source?: string
}

export type CopilotPart =
  | { type: 'text', text: string }
  | { type: 'attachment', attachment: CopilotAttachment }

export interface CopilotMessage {
  id: string
  role: 'user' | 'assistant'
  parts: CopilotPart[]
}

// How long the mock "thinks" before replying — long enough to show the typing
// indicator, short enough not to feel broken.
const REPLY_DELAY_MS = 700

// Module-level so stop()/regenerate() from any component instance cancel the same
// in-flight reply (the state itself is shared via useState below).
let replyTimer: ReturnType<typeof setTimeout> | null = null

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

/** Turn a widget/group title into a safe file base name. */
function slug(title: string | undefined, fallback: string): string {
  const base = (title ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || fallback
}

export function useCopilot() {
  const { t } = useI18n()
  const { copilotOpen } = useCopilotPanel()
  const capture = useWidgetCapture()

  // Shared conversation state (in-memory, session-scoped).
  const messages = useState<CopilotMessage[]>('nexow-copilot-messages', () => [])
  const status = useState<CopilotStatus>('nexow-copilot-status', () => 'ready')
  // Draft attachments staged in the composer, waiting to be sent with the next prompt.
  const pending = useState<CopilotAttachment[]>('nexow-copilot-pending', () => [])

  function open() {
    copilotOpen.value = true
  }

  function addAttachment(att: CopilotAttachment) {
    pending.value = [...pending.value, att]
  }

  function removeAttachment(id: string) {
    pending.value = pending.value.filter(a => a.id !== id)
  }

  function clearPending() {
    pending.value = []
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

  /** Stage files chosen from the composer's attach button (images + JSON/CSV/text). */
  async function attachFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      try {
        const isImage = file.type.startsWith('image/')
        const url = await readFile(file, 'dataURL')
        if (isImage) {
          addAttachment({
            id: uid(),
            kind: 'image',
            name: file.name,
            mediaType: file.type || 'image/png',
            url,
            size: file.size,
            source: t('copilot.upload')
          })
        }
        else {
          const text = await readFile(file, 'text')
          addAttachment({
            id: uid(),
            kind: 'data',
            name: file.name,
            mediaType: file.type || 'text/plain',
            url,
            text,
            size: file.size,
            source: t('copilot.upload')
          })
        }
      }
      catch {
        notify({ level: 'error', title: t('copilot.attachError', { name: file.name }) })
      }
    }
  }

  function scheduleReply() {
    if (replyTimer) clearTimeout(replyTimer)
    status.value = 'submitted'
    replyTimer = setTimeout(() => {
      replyTimer = null
      messages.value = [
        ...messages.value,
        { id: uid(), role: 'assistant', parts: [{ type: 'text', text: t('copilot.comingSoon') }] }
      ]
      status.value = 'ready'
    }, REPLY_DELAY_MS)
  }

  /** Submit the composer: text + any staged attachments, then the mock reply. */
  function send(text: string) {
    const body = text.trim()
    if (!body && pending.value.length === 0) return

    const parts: CopilotPart[] = [
      ...pending.value.map((attachment): CopilotPart => ({ type: 'attachment', attachment })),
      ...(body ? [{ type: 'text', text: body } as CopilotPart] : [])
    ]
    messages.value = [...messages.value, { id: uid(), role: 'user', parts }]
    clearPending()
    scheduleReply()
  }

  /** Cancel an in-flight mock reply (wired to ChatPromptSubmit's stop). */
  function stop() {
    if (replyTimer) {
      clearTimeout(replyTimer)
      replyTimer = null
    }
    status.value = 'ready'
  }

  /** Re-run the last reply (wired to ChatPromptSubmit's reload). */
  function regenerate() {
    if (!messages.value.length) return
    // Drop a trailing assistant message so the reply isn't duplicated.
    const last = messages.value[messages.value.length - 1]
    if (last?.role === 'assistant') messages.value = messages.value.slice(0, -1)
    scheduleReply()
  }

  /** Wipe the conversation and any staged attachments. */
  function clearConversation() {
    if (replyTimer) {
      clearTimeout(replyTimer)
      replyTimer = null
    }
    messages.value = []
    pending.value = []
    status.value = 'ready'
  }

  // ---- Widget context-menu entry points ----

  function commitImage(opts: { dataUrl: string, title?: string, fallback?: string }) {
    addAttachment({
      id: uid(),
      kind: 'image',
      name: `${slug(opts.title, opts.fallback ?? 'widget')}.png`,
      mediaType: 'image/png',
      url: opts.dataUrl,
      size: Math.round((opts.dataUrl.length * 3) / 4),
      source: opts.title
    })
    notify({ level: 'success', title: t('copilot.attachedImage', { name: opts.title || t('copilot.widget') }) })
  }

  function commitData(widget: { id: string, title?: string }, json: string) {
    addAttachment({
      id: uid(),
      kind: 'data',
      name: `${slug(widget.title, 'widget')}.json`,
      mediaType: 'application/json',
      url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
      text: json,
      size: json.length,
      source: widget.title
    })
    notify({ level: 'success', title: t('copilot.attachedData', { name: widget.title || t('copilot.widget') }) })
  }

  /** Stage an already-rasterized PNG (opens the panel + toasts). Shared by the
   *  widget and group image sends. Pass `sourceSelector` to fly from the element. */
  function stageImage(opts: {
    dataUrl: string
    title?: string
    fallback?: string
    sourceSelector?: string
  }) {
    const transfer = useCopilotTransfer()
    const finish = () => {
      open()
      commitImage(opts)
    }
    if (opts.sourceSelector) {
      void transfer.flyFromSource({
        selector: opts.sourceSelector,
        kind: 'image',
        dataUrl: opts.dataUrl,
        onComplete: finish
      })
      return
    }
    finish()
  }

  /** "Send image to Copilot": rasterize the widget and stage it as an attachment. */
  async function sendWidgetImage(widget: { id: string, title?: string }) {
    try {
      const { dataUrl } = await capture.snapshotWidget({ id: widget.id })
      const transfer = useCopilotTransfer()
      await transfer.flyFromWidget({
        widgetId: widget.id,
        kind: 'image',
        dataUrl,
        onComplete: () => {
          open()
          commitImage({ dataUrl, title: widget.title })
        }
      })
    }
    catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  /** "Send data to Copilot": read the widget's host-visible state and stage it as JSON. */
  async function sendWidgetData(widget: { id: string, title?: string }) {
    try {
      const state = await getWidgetState(widget.id).catch(() => ({}))
      const payload = { widget: { id: widget.id, title: widget.title ?? '' }, state }
      const json = JSON.stringify(payload, null, 2)
      const transfer = useCopilotTransfer()
      await transfer.flyFromWidget({
        widgetId: widget.id,
        kind: 'data',
        onComplete: () => {
          open()
          commitData(widget, json)
        }
      })
    }
    catch {
      notify({ level: 'error', title: t('copilot.sendError') })
    }
  }

  const isEmpty = computed(() => messages.value.length === 0)

  return {
    messages,
    status,
    pending,
    isEmpty,
    open,
    addAttachment,
    removeAttachment,
    clearPending,
    attachFiles,
    send,
    stop,
    regenerate,
    clearConversation,
    stageImage,
    sendWidgetImage,
    sendWidgetData
  }
}

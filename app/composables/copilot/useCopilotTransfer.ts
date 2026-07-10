// Flies a widget snapshot (or data chip) into the Copilot chat prompt when content
// is sent from the widget context menu. Skipped when reduced-motion is on or when
// the source/target cannot be measured.

export type CopilotTransferKind = 'image' | 'data'

export interface CopilotTransferRequest {
  id: string
  kind: CopilotTransferKind
  dataUrl?: string
  from: { x: number, y: number }
  to: { x: number, y: number }
  onComplete: () => void
}

const COPILOT_PROMPT_SELECTOR = '[data-copilot-prompt]'
const PANEL_OPEN_WAIT_MS = 240

function center(rect: DOMRect) {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

async function waitForPromptTarget(maxMs = 600): Promise<Element | null> {
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    const el = document.querySelector(COPILOT_PROMPT_SELECTOR)
    if (el) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) return el
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  return null
}

function prefersReducedMotion(): boolean {
  return import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useCopilotTransfer() {
  const request = useState<CopilotTransferRequest | null>('nexow-copilot-transfer', () => null)
  const promptLanding = useState('nexow-copilot-prompt-landing', () => false)

  function clearRequest() {
    request.value = null
  }

  function pulsePrompt() {
    promptLanding.value = true
    window.setTimeout(() => { promptLanding.value = false }, 400)
  }

  /** Open Copilot on the chat tab and wait for the prompt to be measurable. */
  async function preparePrompt() {
    const { copilotOpen, copilotTab } = useCopilotPanel()
    copilotOpen.value = true
    copilotTab.value = 'chat'
    await nextTick()
    await new Promise<void>((resolve) => window.setTimeout(resolve, PANEL_OPEN_WAIT_MS))
    return waitForPromptTarget()
  }

  /**
   * Animate from a dashboard element into the Copilot prompt, then run `onComplete`
   * (typically staging the attachment). Falls back to immediate `onComplete` when
   * animation is unavailable.
   */
  async function flyFromSource(opts: {
    selector: string
    kind: CopilotTransferKind
    dataUrl?: string
    onComplete: () => void
  }) {
    if (!import.meta.client || prefersReducedMotion()) {
      const { copilotOpen, copilotTab } = useCopilotPanel()
      copilotOpen.value = true
      copilotTab.value = 'chat'
      opts.onComplete()
      return
    }

    const sourceEl = document.querySelector(opts.selector)
    if (!sourceEl) {
      await preparePrompt()
      opts.onComplete()
      return
    }

    const from = center(sourceEl.getBoundingClientRect())
    const target = await preparePrompt()
    if (!target) {
      opts.onComplete()
      return
    }

    const to = center(target.getBoundingClientRect())
    request.value = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
      kind: opts.kind,
      dataUrl: opts.dataUrl,
      from,
      to,
      onComplete: opts.onComplete
    }
  }

  function flyFromWidget(opts: {
    widgetId: string
    kind: CopilotTransferKind
    dataUrl?: string
    onComplete: () => void
  }) {
    return flyFromSource({
      selector: `[data-widget-id="${opts.widgetId}"]`,
      kind: opts.kind,
      dataUrl: opts.dataUrl,
      onComplete: opts.onComplete
    })
  }

  return { request, promptLanding, clearRequest, pulsePrompt, flyFromSource, flyFromWidget }
}

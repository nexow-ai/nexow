// The "send this widget to Copilot" hand-off. The animation is decoration; the
// CONTRACT is that `onComplete` (which stages the attachment on the prompt) always
// runs exactly once, on every branch — reduced motion, a source element that has
// gone away, a Copilot prompt that never becomes measurable, and the happy path
// where it is deferred to the flight's landing. A branch that forgot it would drop
// the user's screenshot silently, which is the regression this file guards.
//
// The second half of the contract is that Copilot is always left OPEN ON THE CHAT
// TAB before the attachment is staged — otherwise the chip lands on a panel the user
// cannot see.
//
// Nothing here is stubbed except the browser measurements happy-dom cannot provide
// (matchMedia, getBoundingClientRect).

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useCopilotTransfer } from '~/composables/copilot/useCopilotTransfer'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'

const realMatchMedia = window.matchMedia

function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes('reduce'),
      media: query,
      addEventListener() {},
      removeEventListener() {}
    })
  })
}

/** An element with a real, measurable rect (happy-dom reports all-zero rects). */
function addEl(attr: string, value: string, rect: { left: number, top: number, width: number, height: number }) {
  const el = document.createElement('div')
  el.setAttribute(attr, value)
  el.getBoundingClientRect = (() => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({})
  })) as () => DOMRect
  document.body.appendChild(el)
  return el
}

const addPrompt = () => addEl('data-copilot-prompt', '', { left: 400, top: 700, width: 200, height: 40 })
const addWidget = (id: string) => addEl('data-widget-id', id, { left: 0, top: 0, width: 100, height: 60 })

let panel: ReturnType<typeof useCopilotPanel>
let api: ReturnType<typeof useCopilotTransfer>

beforeEach(() => {
  document.body.innerHTML = ''
  setReducedMotion(false)
  panel = useCopilotPanel()
  panel.copilotOpen.value = false
  panel.copilotTab.value = 'history'
  api = useCopilotTransfer()
  api.clearRequest()
  api.promptLanding.value = false
})

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: realMatchMedia })
})

describe('useCopilotTransfer.flyFromSource', () => {
  it('stages a flight from the source centre to the prompt centre, deferring onComplete to the landing', async () => {
    addWidget('w1')
    addPrompt()
    let completed = 0

    await api.flyFromSource({
      selector: '[data-widget-id="w1"]',
      kind: 'image',
      dataUrl: 'data:image/png;base64,AAA',
      onComplete: () => { completed++ }
    })

    const req = api.request.value
    expect(req).not.toBeNull()
    expect(req!.kind).toBe('image')
    expect(req!.dataUrl).toBe('data:image/png;base64,AAA')
    expect(req!.from).toEqual({ x: 50, y: 30 })
    expect(req!.to).toEqual({ x: 500, y: 720 })
    expect(req!.id).toBeTruthy()

    // The attachment is staged when the chip LANDS, not when the flight starts.
    expect(completed).toBe(0)
    req!.onComplete()
    expect(completed).toBe(1)
  })

  it('opens Copilot on the chat tab before the chip can land', async () => {
    addWidget('w1')
    addPrompt()

    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'data', onComplete: () => {} })

    expect(panel.copilotOpen.value).toBe(true)
    expect(panel.copilotTab.value).toBe('chat')
  })

  it('gives each flight its own id, so a second send replaces the first', async () => {
    addWidget('w1')
    addPrompt()

    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'data', onComplete: () => {} })
    const first = api.request.value!.id
    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'data', onComplete: () => {} })
    const second = api.request.value!.id

    expect(first).toBeTruthy()
    expect(second).not.toBe(first)
  })

  it('runs onComplete immediately, without a flight, when reduced motion is on', async () => {
    setReducedMotion(true)
    addWidget('w1')
    addPrompt()
    let completed = 0

    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'image', onComplete: () => { completed++ } })

    expect(completed).toBe(1)
    expect(api.request.value).toBeNull()
    // The panel still has to be there for the attachment to land on.
    expect(panel.copilotOpen.value).toBe(true)
    expect(panel.copilotTab.value).toBe('chat')
  })

  it('still stages the attachment when the source element has gone away', async () => {
    addPrompt() // no [data-widget-id] in the document
    let completed = 0

    await api.flyFromSource({ selector: '[data-widget-id="gone"]', kind: 'data', onComplete: () => { completed++ } })

    expect(completed).toBe(1)
    expect(api.request.value).toBeNull()
    expect(panel.copilotOpen.value).toBe(true)
    expect(panel.copilotTab.value).toBe('chat')
  })

  it('still stages the attachment when the prompt never becomes measurable', async () => {
    addWidget('w1')
    // A prompt element that renders at zero size never qualifies as a target.
    addEl('data-copilot-prompt', '', { left: 0, top: 0, width: 0, height: 0 })
    let completed = 0

    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'image', onComplete: () => { completed++ } })

    expect(completed).toBe(1)
    expect(api.request.value).toBeNull()
  })
})

describe('useCopilotTransfer.flyFromWidget', () => {
  it('addresses the widget by its canvas data attribute', async () => {
    addWidget('w-abc')
    addPrompt()

    await api.flyFromWidget({ widgetId: 'w-abc', kind: 'data', onComplete: () => {} })

    expect(api.request.value).not.toBeNull()
    expect(api.request.value!.from).toEqual({ x: 50, y: 30 })
  })

  it('falls back to staging when no widget carries that id', async () => {
    addWidget('w-abc')
    addPrompt()
    let completed = 0

    await api.flyFromWidget({ widgetId: 'w-other', kind: 'data', onComplete: () => { completed++ } })

    expect(completed).toBe(1)
    expect(api.request.value).toBeNull()
  })
})

describe('useCopilotTransfer request lifecycle', () => {
  it('clearRequest retires a landed flight', async () => {
    addWidget('w1')
    addPrompt()

    await api.flyFromSource({ selector: '[data-widget-id="w1"]', kind: 'image', onComplete: () => {} })
    expect(api.request.value).not.toBeNull()

    api.clearRequest()
    expect(api.request.value).toBeNull()
  })

  it('pulsePrompt raises the landing highlight and drops it again', async () => {
    expect(api.promptLanding.value).toBe(false)
    api.pulsePrompt()
    expect(api.promptLanding.value).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(api.promptLanding.value).toBe(false)
  })
})

// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SPECTATOR_REFUSAL } from '~/widgets/bridge/spectatorGate'
import { checkDraft, decodeFindings, draftFindings, encodeFindings, noteDraft, registerDraftChecker } from '~/widgets/draftCheck'
import { answerBrowserTool } from '~/composables/widgets/useWidgetConsole'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'

const log = (message: string, level: 'error' | 'log' = 'error') => ({ level, message, time: 1 }) as never
const good = { rendered: true, horizontalOverflow: false, lowContrast: 0, offThemeBg: false, tinyText: 0 }
const files = [{ path: 'index.js', code: 'export const render = () => {}' }]

describe('draftFindings', () => {
  it('reports a crash, and then says nothing about how the crash looks', () => {
    const out = draftFindings([log('totals is not defined')], { ...good, rendered: false, tinyText: 40 })
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('totals is not defined')
  })

  it.each([
    'Uncaught TypeError: rows.map is not a function (about:srcdoc:1)',
    'Unhandled rejection: TypeError: x is undefined',
    "Cannot read properties of undefined (reading 'items')",
    "The requested module '@w/a.js' does not provide an export named 'b'"
  ])('takes %s for a crash', (message) => { expect(draftFindings([log(message)], good)).toHaveLength(1) })

  it('ignores what the restricted run itself causes, and the widget\'s own error lines', () => {
    expect(draftFindings([
      log(`Unhandled rejection: Error: ${SPECTATOR_REFUSAL}`),
      log('could not load: TypeError'),
      log("TypeError: Cannot read properties of null (reading 'x')\n at load"),
      log('HTTP 403')
    ], { ...good, rendered: false })).toEqual([])
  })

  it('reports unreadable text, but not one small caption', () => {
    expect(draftFindings([], { ...good, tinyText: 2 })).toEqual([])
    expect(draftFindings([], { ...good, tinyText: 12 })[0]).toMatch(/12 text elements are under 11px/)
    expect(SANDBOX_SRCDOC).toContain('s.tinyText =')
  })
})

describe('checkDraft', () => {
  let off = () => {}
  afterEach(() => { off(); noteDraft('w', null); vi.useRealTimers() })

  it('is clean when nothing can run the draft, when the run throws and when it hangs', async () => {
    expect(await checkDraft('w', files)).toEqual([])
    off = registerDraftChecker('w', () => Promise.reject(new Error('x')))
    expect(await checkDraft('w', files)).toEqual([])
    off = registerDraftChecker('w', () => new Promise(() => {}))
    vi.useFakeTimers()
    const run = checkDraft('w', files)
    await vi.advanceTimersByTimeAsync(13_000)
    expect(await run).toEqual([])
  })

  it('answers the server-side loop with the draft this tab was streamed', async () => {
    const check = vi.fn(async () => ['broken'])
    off = registerDraftChecker('w', check)
    noteDraft('w', files)
    const post = vi.fn(async () => ({}))
    await answerBrowserTool('w', { jobId: 'j', toolUseId: 'check-1', name: 'check_draft', input: {} }, { post })
    expect(check).toHaveBeenCalledWith(files)
    expect(decodeFindings((post.mock.calls[0] as unknown as [string, { result: string }])[1].result)).toEqual(['broken'])
  })

  it('reads anything that is not a verdict as no findings', () => {
    expect(decodeFindings('error: no browser answered')).toEqual([])
    expect(decodeFindings(encodeFindings(['a', 'b']))).toEqual(['a', 'b'])
  })
})

// WidgetsReportBuildModal — "Report this build" from widget chat. What matters:
//
//   * the message is required; the debug payload is opt-in and OFF-BY-DEFAULT-OFF
//     is wrong here — it defaults ON (like the app-wide bug reporter's diagnostics
//     toggle) because that is what makes a report actionable, but turning it off
//     must mean the debug object is never sent at all, not sent-and-ignored;
//   * this device's runtime logs for the version (getVersionLogs — IndexedDB) are
//     read on every open, not just when the toggle is on, so the hint can say
//     what's available; only the debug object's contents change with the toggle;
//   * a failed send keeps the form (the message isn't lost);
//   * the form is rebuilt on every open — a message written for one turn must
//     never be filed against the next one.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ReportBuildModal from '~/components/widgets/ReportBuildModal.vue'
import { getVersionLogs } from '~/widgets/db'

vi.mock('~/widgets/db', () => ({
  getVersionLogs: vi.fn(async () => [])
}))

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

const post = vi.fn(async (_url: string, _init: { body: Record<string, unknown> }) => ({ ok: true, id: 'r1' }))
const mockGetVersionLogs = vi.mocked(getVersionLogs)

const bodyText = () => document.body.textContent ?? ''
const buttons = () => [...document.body.querySelectorAll('button')]

function button(label: string): HTMLButtonElement {
  const match = buttons().find((b) => (b.textContent ?? '').trim() === label)
  if (!match) throw new Error(`no button labelled ${label}`)
  return match as HTMLButtonElement
}

function typeMessage(value: string) {
  const textarea = document.body.querySelector('textarea')
  if (!textarea) throw new Error('no message field rendered')
  textarea.value = value
  textarea.dispatchEvent(new Event('input'))
}

function toggleIncludeDebug() {
  const toggle = document.body.querySelector('button[role="switch"]')
  if (!toggle) throw new Error('no include-debug switch rendered')
  toggle.dispatchEvent(new Event('click'))
}

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 5; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

const sentBody = () => post.mock.calls[0]?.[1]?.body

/** Mount closed, then open — the form is (re)built by the open watch. */
async function open(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(ReportBuildModal, {
    props: {
      open: false,
      widgetId: 'w1',
      messageId: 'm1',
      turnId: 't1',
      versionId: 'v1',
      prompt: 'a btc chart',
      code: 'export default { render() {} }',
      response: 'Built it!',
      thinking: 'reasoned about it',
      ...props
    }
  })) as VueWrapper
  await wrapper.setProps({ open: true })
  await settle(wrapper)
  return wrapper
}

afterEach(() => {
  document.body.innerHTML = ''
})

beforeEach(() => {
  vi.clearAllMocks()
  post.mockResolvedValue({ ok: true, id: 'r1' })
  mockGetVersionLogs.mockResolvedValue([])
  vi.stubGlobal('$fetch', post)
})

describe('WidgetsReportBuildModal — the form', () => {
  it('will not send an empty message', async () => {
    await open()
    expect(button('Send report').hasAttribute('disabled')).toBe(true)
  })

  it('enables sending once a message is typed', async () => {
    const wrapper = await open()
    typeMessage('Chart never rendered.')
    await settle(wrapper)
    expect(button('Send report').hasAttribute('disabled')).toBe(false)
  })

  it('refuses an over-long message', async () => {
    const wrapper = await open()
    typeMessage('x'.repeat(4001))
    await settle(wrapper)
    expect(button('Send report').hasAttribute('disabled')).toBe(true)
  })

  it('defaults debug info to included — most reports need it to be actionable', async () => {
    await open()
    const toggle = document.body.querySelector('button[role="switch"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
  })

  it('reads this device\'s runtime logs for the version on every open', async () => {
    await open({ versionId: 'v9' })
    expect(mockGetVersionLogs).toHaveBeenCalledWith('v9', 200)
  })

  it('closes without sending from Cancel', async () => {
    const wrapper = await open()
    typeMessage('drafted but abandoned')
    await settle(wrapper)
    button('Cancel').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(post).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})

describe('WidgetsReportBuildModal — sending', () => {
  it('posts the message with every id and the debug payload by default', async () => {
    const wrapper = await open()
    typeMessage('  Chart never rendered.  ')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(post.mock.calls[0]![0]).toBe('/api/widgets/report')
    expect(sentBody()).toMatchObject({
      widgetId: 'w1',
      messageId: 'm1',
      turnId: 't1',
      versionId: 'v1',
      message: 'Chart never rendered.',
      includeDebug: true,
      debug: {
        prompt: 'a btc chart',
        code: 'export default { render() {} }',
        response: 'Built it!',
        thinking: 'reasoned about it'
      }
    })
  })

  it('includes this device\'s recent logs in the debug payload', async () => {
    mockGetVersionLogs.mockResolvedValue([{ level: 'error', message: 'TypeError: x is undefined', time: 1 }])
    const wrapper = await open()
    typeMessage('Crashes on load.')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sentBody()).toMatchObject({
      debug: { logs: [{ level: 'error', message: 'TypeError: x is undefined', time: 1 }] }
    })
  })

  // Opting out has to mean NOT SENT, not sent-and-ignored.
  it('sends no debug object at all when the toggle is off', async () => {
    const wrapper = await open()
    typeMessage('Chart never rendered.')
    toggleIncludeDebug()
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sentBody()).toMatchObject({ includeDebug: false, debug: null })
  })

  it('confirms and closes on success', async () => {
    const wrapper = await open()
    typeMessage('Chart never rendered.')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith({ level: 'success', title: expect.stringContaining('report was sent') })
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  // Losing a typed-out repro to a failed request is how a report goes unfiled.
  it('keeps the modal and the message when the send fails', async () => {
    post.mockRejectedValueOnce(new Error('Network down'))
    const wrapper = await open()
    typeMessage('Chart never rendered.')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
      description: 'Network down'
    }))
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
    expect(document.body.querySelector('textarea')?.value).toBe('Chart never rendered.')
  })

  // A message written for one turn must never be filed against the next one.
  it('starts every open from a blank message and the default toggle', async () => {
    const wrapper = await open()
    typeMessage('for turn one only')
    toggleIncludeDebug()
    await settle(wrapper)

    await wrapper.setProps({ open: false })
    await settle(wrapper)
    await wrapper.setProps({ open: true, messageId: 'm2', turnId: 't2', versionId: 'v2' })
    await settle(wrapper)

    expect(document.body.querySelector('textarea')?.value ?? '').toBe('')
    const toggle = document.body.querySelector('button[role="switch"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
  })

  it('never fires twice from a double click', async () => {
    let release: (value: { ok: boolean, id: string }) => void = () => {}
    post.mockReturnValue(new Promise((resolve) => { release = resolve }))
    const wrapper = await open()
    typeMessage('Chart never rendered.')
    await settle(wrapper)

    button('Send report').dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()
    button('Send report').dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()
    expect(post).toHaveBeenCalledTimes(1)

    release({ ok: true, id: 'r1' })
    await settle(wrapper)
  })
})

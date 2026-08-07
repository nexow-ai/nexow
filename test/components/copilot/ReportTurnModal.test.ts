// CopilotReportTurnModal — "Report a problem" from Copilot chat. What matters:
//
//   * the message is required; the debug payload is opt-in and defaults ON;
//   * turning debug off means the debug object is never sent at all;
//   * a failed send keeps the form (the message isn't lost);
//   * the form is rebuilt on every open.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ReportTurnModal from '~/components/copilot/ReportTurnModal.vue'

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

const post = vi.fn(async (_url: string, _init: { body: Record<string, unknown> }) => ({ ok: true, id: 'r1' }))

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

async function open(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(ReportTurnModal, {
    props: {
      open: false,
      conversationId: 'c1',
      messageId: 'm1',
      prompt: 'what moved markets?',
      response: 'Here is a summary.',
      thinking: 'checking headlines',
      events: '[search done] markets today',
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
  vi.stubGlobal('$fetch', post)
})

describe('CopilotReportTurnModal — the form', () => {
  it('will not send an empty message', async () => {
    await open()
    expect(button('Send report').hasAttribute('disabled')).toBe(true)
  })

  it('enables sending once a message is typed', async () => {
    const wrapper = await open()
    typeMessage('Bad answer.')
    await settle(wrapper)
    expect(button('Send report').hasAttribute('disabled')).toBe(false)
  })

  it('defaults conversation details to included', async () => {
    await open()
    const toggle = document.body.querySelector('button[role="switch"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
  })
})

describe('CopilotReportTurnModal — sending', () => {
  it('posts the message with conversation details by default', async () => {
    const wrapper = await open()
    typeMessage('  The search hung.  ')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(post.mock.calls[0]![0]).toBe('/api/copilot/report')
    expect(sentBody()).toMatchObject({
      conversationId: 'c1',
      messageId: 'm1',
      message: 'The search hung.',
      includeDebug: true,
      debug: {
        prompt: 'what moved markets?',
        response: 'Here is a summary.',
        thinking: 'checking headlines',
        events: '[search done] markets today'
      }
    })
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
  })

  it('sends debug: null when the toggle is off', async () => {
    const wrapper = await open()
    toggleIncludeDebug()
    typeMessage('Wrong answer.')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sentBody()).toMatchObject({
      includeDebug: false,
      debug: null,
      message: 'Wrong answer.'
    })
  })

  it('keeps the form open and the typed message on failure', async () => {
    post.mockRejectedValueOnce(new Error('network down'))
    const wrapper = await open()
    typeMessage('Keep this.')
    await settle(wrapper)
    button('Send report').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
    expect((document.body.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Keep this.')
  })

  it('rebuilds a fresh form on every open', async () => {
    const wrapper = await open()
    typeMessage('stale for turn A')
    await settle(wrapper)
    await wrapper.setProps({ open: false })
    await settle(wrapper)
    await wrapper.setProps({ open: true, messageId: 'm2' })
    await settle(wrapper)

    expect((document.body.querySelector('textarea') as HTMLTextAreaElement).value).toBe('')
  })
})

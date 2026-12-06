// The app-wide bug reporter. Two things it must get right:
//
//   * DIAGNOSTICS ARE OPT-IN, and opting out has to mean the browser string and
//     the current URL never leave the device — not that they are sent and
//     ignored. The checkbox is a privacy control, so the payload is the assertion.
//   * A FAILED SEND KEEPS THE FORM. Losing a typed-out repro because the request
//     404'd is the one outcome that guarantees the bug never gets reported.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ReportBugModal from '~/components/shell/ReportBugModal.vue'

const { state, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  state: {} as { open: Ref<boolean> }
}))
state.open = ref(true)

// Keep the module's other exports — the toast plugin registers a sink through it
// during app init, and a bare factory takes the whole boot down.
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
mockNuxtImport('useReportBugModal', () => () => ({ open: state.open }))

const post = vi.fn(async (_url: string, _init: { body: Record<string, unknown> }) => ({ ok: true }))

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.open.value = true
  vi.clearAllMocks()
  post.mockResolvedValue({ ok: true })
  vi.stubGlobal('$fetch', post)
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function mount() {
  const wrapper = await mountSuspended(ReportBugModal, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body

/** Fill and submit the form, returning the request body that was POSTed. */
async function submit(wrapper: Awaited<ReturnType<typeof mount>>, over: Record<string, unknown> = {}) {
  const form = wrapper.findComponent({ name: 'UForm' })
  Object.assign(form.props('state') as Record<string, unknown>, {
    title: 'Widgets vanish',
    description: 'Dragging one onto a screen tab loses it.',
    ...over
  })
  await wrapper.vm.$nextTick()
  await (form.vm as unknown as { submit: () => Promise<void> }).submit()
}

const sentBody = () => post.mock.calls[0]?.[1]?.body

describe('ReportBugModal', () => {
  it('opens from the shared store, so any surface can raise it', async () => {
    await mount()

    expect(body().textContent).toContain('Report a bug')
    expect(body().textContent).toContain("Tell us what went wrong")
  })

  // The version is what turns "it broke" into something reproducible.
  it('shows the build the report will be filed against', async () => {
    await mount()

    expect(body().textContent).toContain('Version')
  })

  describe('validation', () => {
    it('will not send without a summary', async () => {
      const wrapper = await mount()
      await submit(wrapper, { title: '   ' })

      expect(post).not.toHaveBeenCalled()
    })

    it('will not send without details', async () => {
      const wrapper = await mount()
      await submit(wrapper, { description: '' })

      expect(post).not.toHaveBeenCalled()
    })
  })

  describe('sending', () => {
    it('posts the report, trimmed, with the app version', async () => {
      const wrapper = await mount()
      await submit(wrapper, { title: '  Widgets vanish  ', description: '  Dragging loses it.  ' })
      await vi.waitFor(() => expect(post).toHaveBeenCalled())

      expect(post.mock.calls[0]![0]).toBe('/api/community/report')
      expect(sentBody()).toMatchObject({
        title: 'Widgets vanish',
        description: 'Dragging loses it.'
      })
      expect(sentBody()!.version).toBeDefined()
    })

    it('confirms and closes on success', async () => {
      const wrapper = await mount()
      await submit(wrapper)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith({
        level: 'success',
        title: 'Thanks — your report was sent'
      }))

      expect(state.open.value).toBe(false)
    })

    // Losing a typed-out repro to a failed request is how a bug goes unreported.
    it('keeps the modal and the text when the send fails', async () => {
      post.mockRejectedValueOnce(new Error('Network down'))
      const wrapper = await mount()
      await submit(wrapper)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        level: 'error',
        title: 'Couldn’t send your report',
        description: 'Network down'
      })))

      expect(state.open.value).toBe(true)
      expect((wrapper.findComponent({ name: 'UForm' }).props('state') as { title: string }).title)
        .toBe('Widgets vanish')
    })
  })

  describe('diagnostics', () => {
    // Opted in by default — it is what makes most reports actionable.
    it('attaches the browser and URL by default', async () => {
      const wrapper = await mount()
      await submit(wrapper)
      await vi.waitFor(() => expect(post).toHaveBeenCalled())

      expect(sentBody()!.diagnostics).toContain('Browser:')
      expect(sentBody()!.diagnostics).toContain('URL:')
    })

    // Opting out has to mean NOT SENT, not sent-and-ignored.
    it('sends nothing about the device when the box is cleared', async () => {
      const wrapper = await mount()
      await submit(wrapper, { includeDiagnostics: false })
      await vi.waitFor(() => expect(post).toHaveBeenCalled())

      expect(sentBody()!.diagnostics).toBeNull()
    })
  })

  // Reopening after a send must not show the previous report, and reopening after
  // a cancel must not resurrect an abandoned draft.
  it('starts blank every time it opens', async () => {
    const wrapper = await mount()
    const form = wrapper.findComponent({ name: 'UForm' })
    Object.assign(form.props('state') as Record<string, unknown>, {
      title: 'stale',
      description: 'stale',
      includeDiagnostics: false
    })

    state.open.value = false
    await wrapper.vm.$nextTick()
    state.open.value = true
    await wrapper.vm.$nextTick()

    expect(form.props('state')).toMatchObject({
      title: '',
      description: '',
      includeDiagnostics: true
    })
  })

  it('cancels without sending anything', async () => {
    const wrapper = await mount()
    const cancel = [...body().querySelectorAll('button')].find(b => b.textContent?.includes('Cancel'))!

    cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(post).not.toHaveBeenCalled()
    expect(state.open.value).toBe(false)
  })
})

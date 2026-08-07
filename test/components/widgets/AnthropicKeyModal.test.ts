// Adding a private Anthropic key from the widget chat gate, without a trip to
// Settings. Two things are load-bearing:
//
//   * SAVING ALSO SWITCHES MODE. A key stored while the app is still in platform
//     mode changes nothing the user can see, and the gate they just dismissed
//     comes straight back. Save and switch are one act.
//   * THE TEST RESULT IS ABOUT THE KEY ON SCREEN. Editing the field after a green
//     tick must clear it — a stale "Key works" next to a different key is a
//     claim about something that was never checked.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AnthropicKeyModal from '~/components/widgets/AnthropicKeyModal.vue'

interface KeyState {
  apiKey: Ref<string>
  hasKey: Ref<boolean>
  setKey: ReturnType<typeof vi.fn>
  setMode: ReturnType<typeof vi.fn>
  validateKey: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    setKey: vi.fn(async () => {}),
    setMode: vi.fn(),
    validateKey: vi.fn(async () => {})
  } as unknown as KeyState
}))
state.apiKey = ref('')
state.hasKey = ref(false)

mockNuxtImport('useApiKey', () => () => ({
  apiKey: state.apiKey,
  hasKey: state.hasKey,
  setKey: state.setKey,
  setMode: state.setMode,
  validateKey: state.validateKey
}))

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.apiKey.value = ''
  state.hasKey.value = false
  vi.clearAllMocks()
  state.setKey.mockResolvedValue(undefined)
  state.validateKey.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(AnthropicKeyModal, {
    props: { open: true, ...props },
    attachTo: document.body
  })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body
const field = () => body().querySelector<HTMLInputElement>('#widget-anthropic-key')!
const button = (label: string) =>
  [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))

async function type(w: Awaited<ReturnType<typeof mount>>, value: string) {
  const input = field()
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await w.vm.$nextTick()
}

describe('AnthropicKeyModal', () => {
  it('explains that the key stays on the device', async () => {
    await mount()

    expect(body().textContent).toContain('your key never leaves this device')
    expect(body().textContent).toContain('It never reaches our servers.')
  })

  // Someone who does not have a key yet needs the door to Anthropic, not a
  // dead-end field.
  it('links out to where a key comes from', async () => {
    await mount()
    const link = body().querySelector('a')!

    expect(link.getAttribute('href')).toContain('console.anthropic.com')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  it('masks the key as it is typed', async () => {
    await mount()

    expect(field().getAttribute('type')).toBe('password')
    expect(field().getAttribute('autocomplete')).toBe('off')
  })

  describe('saving', () => {
    it('cannot save an empty or blank field', async () => {
      const wrapper = await mount()
      expect(button('Save & generate')!.hasAttribute('disabled')).toBe(true)

      await type(wrapper, '   ')
      expect(button('Save & generate')!.hasAttribute('disabled')).toBe(true)
    })

    it('stores the key, trimmed', async () => {
      const wrapper = await mount()
      await type(wrapper, '  sk-ant-abc  ')
      button('Save & generate')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.setKey).toHaveBeenCalledWith('sk-ant-abc'))
    })

    // A key stored while still in platform mode changes nothing visible, and the
    // gate the user just dismissed comes straight back.
    it('switches to private mode as part of the same act', async () => {
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Save & generate')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.setMode).toHaveBeenCalledWith('private'))
    })

    it('closes once the key is in', async () => {
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Save & generate')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false]))
    })

    // A failed write must not close over the user's typing or claim a mode that
    // has no key behind it.
    it('stays open and stays in the old mode when the write fails', async () => {
      state.setKey.mockRejectedValueOnce(new Error('idb closed'))
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Save & generate')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.setKey).toHaveBeenCalled())
      expect(state.setMode).not.toHaveBeenCalled()
      expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
      // …and it SAYS so. Staying open silently leaves the user pressing a button
      // that appears to do nothing, and the reason escaping as an unhandled
      // rejection reaches no one.
      await vi.waitFor(() => expect(body().textContent).toContain('idb closed'))
    })
  })

  describe('testing the key', () => {
    it('checks what is in the field', async () => {
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.validateKey).toHaveBeenCalledWith('sk-ant-abc'))
    })

    // With an empty field but a key already stored, Test checks the stored one.
    it('checks the stored key when the field is empty', async () => {
      state.hasKey.value = true
      await mount()
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.validateKey).toHaveBeenCalledWith(undefined))
    })

    it('cannot test with nothing typed and nothing stored', async () => {
      await mount()

      expect(button('Test')!.hasAttribute('disabled')).toBe(true)
    })

    it('confirms a working key', async () => {
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(body().textContent).toContain('Key works'))
    })

    // The reason matters: a rejected key and an unreachable API need different
    // responses from the user.
    it('reports why a check failed', async () => {
      state.validateKey.mockRejectedValueOnce(new Error('401 invalid x-api-key'))
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-bad')
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(body().textContent).toContain('Key check failed'))
      expect(body().textContent).toContain('401 invalid x-api-key')
    })

    // A green tick beside a key that was never checked is a false claim.
    it('drops the result as soon as the key is edited', async () => {
      const wrapper = await mount()
      await type(wrapper, 'sk-ant-abc')
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(body().textContent).toContain('Key works'))

      await type(wrapper, 'sk-ant-different')
      expect(body().textContent).not.toContain('Key works')
    })

    // Reopening for a fresh attempt must not show the previous verdict.
    it('starts clean each time it opens', async () => {
      const wrapper = await mount({ open: false })
      await wrapper.setProps({ open: true })
      await type(wrapper, 'sk-ant-bad')
      state.validateKey.mockRejectedValueOnce(new Error('nope'))
      button('Test')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(body().textContent).toContain('Key check failed'))

      await wrapper.setProps({ open: false })
      await wrapper.setProps({ open: true })
      await wrapper.vm.$nextTick()

      expect(body().textContent).not.toContain('Key check failed')
    })
  })

  // Editing an existing key should start from what is already there rather than
  // making the user retype it from the console.
  it('pre-fills the key already stored', async () => {
    state.apiKey.value = 'sk-ant-existing'
    await mount()

    await vi.waitFor(() => expect(field().value).toBe('sk-ant-existing'))
  })
})

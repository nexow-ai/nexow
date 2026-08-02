// Account → Privacy. It runs the two storage-mode moves, and the two directions
// are NOT symmetric — which is the whole reason this component is careful:
//
//   cloud → local is destructive at the cloud end. Other devices lose access,
//   bots pause, and their broker credentials are deleted permanently. So it takes
//   a TYPED confirmation, not a click.
//
//   local → cloud only uploads, so a plain confirm is honest.
//
// The failure reporting is the other load-bearing part. "Nothing was lost" is a
// promise, and once bots have been removed from the cloud it is no longer true —
// broker credentials are unrecoverable by design. Saying it anyway would be the
// worst kind of reassurance.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PrivacySection from '~/components/account/PrivacySection.vue'

interface PrivacyState {
  mode: Ref<string>
  profile: Ref<Record<string, unknown> | null>
  updateProfile: ReturnType<typeof vi.fn>
  activate: ReturnType<typeof vi.fn>
  deactivate: ReturnType<typeof vi.fn>
  retryWipe: ReturnType<typeof vi.fn>
}

const { state, notify, BotsAlreadyRemovedError } = vi.hoisted(() => {
  class BotsAlreadyRemovedError extends Error {}
  return {
    notify: vi.fn(),
    BotsAlreadyRemovedError,
    state: {
      updateProfile: vi.fn(async () => ({ error: null })),
      activate: vi.fn(async () => ({})),
      deactivate: vi.fn(async () => ({})),
      retryWipe: vi.fn(async () => {})
    } as unknown as PrivacyState
  }
})
state.mode = ref('cloud')
state.profile = ref<Record<string, unknown> | null>({ default_post_visibility: 'public' })

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
vi.mock('~/sync/mode', () => ({ storageModeRef: () => state.mode }))
vi.mock('~/sync/privacyMode', () => ({
  activatePrivacyMode: state.activate,
  deactivatePrivacyMode: state.deactivate,
  retryCloudWipe: state.retryWipe,
  BotsAlreadyRemovedError
}))
mockNuxtImport('useAuth', () => () => ({
  profile: state.profile,
  updateProfile: state.updateProfile
}))

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.mode.value = 'cloud'
  state.profile.value = { default_post_visibility: 'public' }
  vi.clearAllMocks()
  // `undecryptable` is part of the real summary and the done panel reads its
  // length — an empty object here made the panel's render throw, which surfaced
  // as an unhandled rejection that failed the RUN while every case still passed.
  state.activate.mockResolvedValue({ undecryptable: [] })
  state.deactivate.mockResolvedValue({})
  state.updateProfile.mockResolvedValue({ error: null })
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(PrivacySection, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body
const modalButton = (label: string) =>
  [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))
const modalInput = () => body().querySelector<HTMLInputElement>('input[type="text"], input:not([type])')

const toggle = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'USwitch' })

/** Flip the privacy switch and let the confirmation render. */
async function requestPrivate(w: Awaited<ReturnType<typeof mount>>) {
  toggle(w).vm.$emit('update:modelValue', true)
  await w.vm.$nextTick()
}

async function typeConfirm(w: Awaited<ReturnType<typeof mount>>, word: string) {
  const input = modalInput()!
  input.value = word
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await w.vm.$nextTick()
}

describe('PrivacySection', () => {
  describe('showing the current mode', () => {
    it('says the data is in the cloud and follows the account', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Cloud storage')
      expect(wrapper.text()).toContain("follows your account to every device")
      expect(toggle(wrapper).props('modelValue')).toBe(false)
    })

    it('says the data is on this device alone in privacy mode', async () => {
      state.mode.value = 'local'
      const wrapper = await mount()

      expect(wrapper.text()).toContain('This device only')
      expect(wrapper.text()).toContain("Nothing of yours is stored in Nexow's cloud")
      expect(toggle(wrapper).props('modelValue')).toBe(true)
    })

    // The trade is real in both directions; hiding the cost of privacy mode
    // would make it look free.
    it('spells out what each mode costs', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Everything syncs in realtime across your devices')
      expect(wrapper.text()).toContain('cloud bots are paused')
      expect(wrapper.text()).toContain('broker credentials are deleted')
    })
  })

  describe('turning privacy mode ON', () => {
    // A click is too cheap for a move that deletes broker credentials and cuts
    // off the user's other devices.
    it('asks for a typed confirmation, not just a click', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)

      expect(body().textContent).toContain('Move your data out of the cloud?')
      expect(body().textContent).toContain('Type PRIVATE to confirm.')
      expect(state.activate).not.toHaveBeenCalled()
    })

    it('names every consequence before asking', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)

      expect(body().textContent).toContain('Your other devices lose access')
      expect(body().textContent).toContain('broker credentials are permanently deleted')
    })

    it('will not run until the word matches', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)

      expect(modalButton('Move to this device')!.hasAttribute('disabled')).toBe(true)
      await typeConfirm(wrapper, 'private-ish')
      expect(modalButton('Move to this device')!.hasAttribute('disabled')).toBe(true)
    })

    // Requiring exact case would fail people who type carefully but in lower
    // case; requiring the word is the point, not the shift key.
    it('accepts the word in any case, trimmed', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, '  private  ')

      expect(modalButton('Move to this device')!.hasAttribute('disabled')).toBe(false)
    })

    it('runs the move once confirmed', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(state.activate).toHaveBeenCalled())
    })

    it('does nothing on cancel', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Cancel')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await wrapper.vm.$nextTick()

      expect(state.activate).not.toHaveBeenCalled()
    })

    // The word has to be retyped every time; a leftover "PRIVATE" would let the
    // next attempt through on one click.
    it('clears the typed word between attempts', async () => {
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Cancel')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await wrapper.vm.$nextTick()

      await requestPrivate(wrapper)
      expect(modalButton('Move to this device')!.hasAttribute('disabled')).toBe(true)
    })
  })

  describe('turning privacy mode OFF', () => {
    beforeEach(() => {
      state.mode.value = 'local'
    })

    // Going back to the cloud only uploads; a typed confirmation would be theatre.
    it('asks plainly, without a typed word', async () => {
      const wrapper = await mount()
      toggle(wrapper).vm.$emit('update:modelValue', false)
      await wrapper.vm.$nextTick()

      const confirm = wrapper.findComponent({ name: 'UiConfirmModal' })
      expect(confirm.props('open')).toBe(true)
      expect(confirm.props('title')).toBe('Move your data back to the cloud?')
    })

    it('runs the move on confirm', async () => {
      const wrapper = await mount()
      toggle(wrapper).vm.$emit('update:modelValue', false)
      await wrapper.vm.$nextTick()

      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')
      await vi.waitFor(() => expect(state.deactivate).toHaveBeenCalled())
    })
  })

  describe('while the move runs', () => {
    it('reports progress and asks the user to stay put', async () => {
      let release!: (v: unknown) => void
      state.activate.mockImplementationOnce((onStep: (s: string) => void) => {
        onStep('copying')
        return new Promise((resolve) => { release = resolve })
      })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('keep this tab open'))
      release({ undecryptable: [] })
    })

    // Flipping the switch mid-move would start a second one over the first.
    it('locks the switch', async () => {
      let release!: (v: unknown) => void
      state.activate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(toggle(wrapper).props('disabled')).toBe(true))
      // A real summary, even though this case only cares about the disabled
      // switch: it resolves as the next test mounts, and a shape the done panel
      // can't render throws there instead of here.
      release({ undecryptable: [] })
    })
  })

  describe('when it finishes', () => {
    it('confirms privacy mode is on', async () => {
      state.activate.mockResolvedValueOnce({ undecryptable: [] })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('Privacy mode is on'))
    })

    // Broker credentials cannot come back; the user has to know to re-enter them.
    it('says how many bots were stashed and that their credentials are gone', async () => {
      state.activate.mockResolvedValueOnce({ botsStashed: 2, undecryptable: [] })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('2 bots were paused'))
      expect(wrapper.text()).toContain('Broker credentials cannot be recovered')
    })

    // A credential that could not be decrypted is silently missing otherwise.
    it('names credentials that need re-entering', async () => {
      state.activate.mockResolvedValueOnce({ undecryptable: ['Binance', 'Kraken'] })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('Binance, Kraken'))
    })

    it('confirms the move back to the cloud', async () => {
      state.mode.value = 'local'
      state.deactivate.mockResolvedValueOnce({ botsRestored: 3 })
      const wrapper = await mount()
      toggle(wrapper).vm.$emit('update:modelValue', false)
      await wrapper.vm.$nextTick()
      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')

      await vi.waitFor(() => expect(wrapper.text()).toContain('Cloud storage is on'))
      expect(wrapper.text()).toContain('3 bots')
    })

    it('flags bots that could not be restored', async () => {
      state.mode.value = 'local'
      state.deactivate.mockResolvedValueOnce({ botsRestoreFailed: true })
      const wrapper = await mount()
      toggle(wrapper).vm.$emit('update:modelValue', false)
      await wrapper.vm.$nextTick()
      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')

      await vi.waitFor(() => expect(wrapper.find('.border-warning\\/40').exists()).toBe(true))
    })
  })

  describe('the local copy survived but the cloud wipe did not', () => {
    // The user's data is safe on the device but still sitting in the cloud —
    // which is the exact opposite of what they asked for.
    it('says so and offers to retry the deletion', async () => {
      state.activate.mockResolvedValueOnce({ undecryptable: [], cloudWipeError: 'network' })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('Retry'))
      await wrapper.findAll('button').find(b => b.text().includes('Retry'))!.trigger('click')
      await vi.waitFor(() => expect(state.retryWipe).toHaveBeenCalled())
    })

    it('drops the warning once the retry succeeds', async () => {
      state.activate.mockResolvedValueOnce({ undecryptable: [], cloudWipeError: 'network' })
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(wrapper.text()).toContain('Retry'))

      await wrapper.findAll('button').find(b => b.text().includes('Retry'))!.trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Retry'))
    })
  })

  describe('when the move fails', () => {
    // Before bots are removed, nothing is lost — and saying so is the whole
    // point of the message.
    it('reassures when the failure came before anything was destroyed', async () => {
      state.activate.mockRejectedValueOnce(new Error('offline'))
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('offline'))
      expect(wrapper.text()).toContain('Nothing was lost')
    })

    // Once the bots are gone from the cloud their credentials are unrecoverable,
    // so "nothing was lost" would be a lie.
    it('does not claim nothing was lost once bots have been removed', async () => {
      state.activate.mockRejectedValueOnce(new BotsAlreadyRemovedError('half way'))
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('half way'))
      expect(wrapper.text()).not.toContain('Nothing was lost')
    })

    // A failed move must leave the switch usable so the user can try again.
    it('unlocks the switch again', async () => {
      state.activate.mockRejectedValueOnce(new Error('offline'))
      const wrapper = await mount()
      await requestPrivate(wrapper)
      await typeConfirm(wrapper, 'PRIVATE')
      modalButton('Move to this device')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      await vi.waitFor(() => expect(wrapper.text()).toContain('offline'))
      expect(toggle(wrapper).props('disabled')).toBe(false)
    })
  })

  describe('the default post audience', () => {
    it('shows the account\'s current default', async () => {
      state.profile.value = { default_post_visibility: 'contacts' }
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'UiSegmentedControl' }).props('modelValue')).toBe('contacts')
    })

    it('saves a new default', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'UiSegmentedControl' }).vm.$emit('update:modelValue', 'contacts')

      await vi.waitFor(() =>
        expect(state.updateProfile).toHaveBeenCalledWith({ default_post_visibility: 'contacts' }))
    })

    // Re-picking what is already selected would be a pointless write.
    it('ignores a pick that changes nothing', async () => {
      const wrapper = await mount()
      wrapper.findComponent({ name: 'UiSegmentedControl' }).vm.$emit('update:modelValue', 'public')
      await wrapper.vm.$nextTick()

      expect(state.updateProfile).not.toHaveBeenCalled()
    })

    it('reports a failed save', async () => {
      state.updateProfile.mockResolvedValueOnce({ error: new Error('nope') })
      const wrapper = await mount()
      wrapper.findComponent({ name: 'UiSegmentedControl' }).vm.$emit('update:modelValue', 'contacts')

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))
    })
  })
})

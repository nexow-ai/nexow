// The App Lock card. It opens flows and otherwise EXPLAINS — which is the point,
// because a 4-digit PIN sounds like a screen saver and is actually a key. Two
// sentences have to survive any rewrite of this card:
//
//   * while locked, the stored keys on this device are ciphertext with nothing on
//     disk that can open them — without that, people dismiss the feature or
//     over-trust it;
//   * there is NO PIN recovery — a trade-off the user has to accept before
//     choosing four digits they might forget.
//
// Every PIN entry happens in the shared dialog so there is one keypad and one
// attempt throttle; this card must never grow its own.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AppLockSection from '~/components/account/AppLockSection.vue'
import { AUTO_LOCK_CHOICES } from '~/utils/security/appLock'

interface LockState {
  enabled: Ref<boolean>
  busy: Ref<boolean>
  status: Ref<string>
  autoLockMs: Ref<number>
  setAutoLock: ReturnType<typeof vi.fn>
  lockNow: ReturnType<typeof vi.fn>
}

const { state, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  state: {
    setAutoLock: vi.fn(async () => {}),
    lockNow: vi.fn(async () => {})
  } as unknown as LockState
}))
state.enabled = ref(false)
state.busy = ref(false)
state.status = ref('ready')
state.autoLockMs = ref(0)

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
mockNuxtImport('useAppLock', () => () => ({
  enabled: state.enabled,
  busy: state.busy,
  status: state.status,
  autoLockMs: state.autoLockMs,
  setAutoLock: state.setAutoLock,
  lockNow: state.lockNow
}))

beforeEach(() => {
  state.enabled.value = false
  state.busy.value = false
  state.status.value = 'ready'
  state.autoLockMs.value = 0
  vi.clearAllMocks()
})

const mount = () =>
  mountSuspended(AppLockSection, { global: { stubs: { AccountAppLockPinDialog: true } } })

const dialog = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findComponent({ name: 'AccountAppLockPinDialog' })
const button = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  w.findAllComponents({ name: 'UButton' }).find(b => b.props('label') === label)

describe('AppLockSection', () => {
  describe('what it explains', () => {
    // "Four digits" reads as cosmetic unless the card says it is a key.
    it('says the PIN seals the stored keys, not just the screen', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('the key that encrypts your stored API keys')
      expect(wrapper.text()).toContain('nothing on this device can decrypt them')
    })

    // The trade-off has to be accepted BEFORE choosing the digits.
    it('warns that there is no recovery', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('There is no PIN recovery')
    })

    it('walks through what happens in three steps', async () => {
      const wrapper = await mount()

      expect(wrapper.findAll('ol li')).toHaveLength(3)
    })
  })

  describe('the status', () => {
    it('reads Off before it is set up', async () => {
      const wrapper = await mount()
      const badge = wrapper.findComponent({ name: 'UBadge' })

      expect(badge.text()).toBe('Off')
      expect(badge.props('color')).toBe('neutral')
    })

    it('reads On once enabled', async () => {
      state.enabled.value = true
      const wrapper = await mount()
      const badge = wrapper.findComponent({ name: 'UBadge' })

      expect(badge.text()).toBe('On')
      expect(badge.props('color')).toBe('success')
    })
  })

  describe('the actions', () => {
    it('offers only Turn on while it is off', async () => {
      const wrapper = await mount()

      expect(button(wrapper, 'Turn on')).toBeDefined()
      expect(button(wrapper, 'Lock now')).toBeUndefined()
      expect(button(wrapper, 'Change PIN')).toBeUndefined()
      expect(button(wrapper, 'Turn off')).toBeUndefined()
    })

    it('offers lock, change and disable once it is on', async () => {
      state.enabled.value = true
      const wrapper = await mount()

      expect(button(wrapper, 'Turn on')).toBeUndefined()
      expect(button(wrapper, 'Lock now')).toBeDefined()
      expect(button(wrapper, 'Change PIN')).toBeDefined()
      expect(button(wrapper, 'Turn off')).toBeDefined()
    })

    // One keypad, one throttle — the card must never take a PIN itself.
    it.each([
      ['Turn on', 'enable', false],
      ['Change PIN', 'change', true],
      ['Turn off', 'disable', true]
    ])('routes %s to the shared dialog', async (label, mode, enabled) => {
      state.enabled.value = enabled
      const wrapper = await mount()
      await button(wrapper, label)!.trigger('click')

      expect(dialog(wrapper).props('open')).toBe(true)
      expect(dialog(wrapper).props('mode')).toBe(mode)
      expect(wrapper.find('input').exists()).toBe(false)
    })

    // Locking is immediate: the PIN is already set, so there is nothing to ask.
    it('locks straight away without a dialog', async () => {
      state.enabled.value = true
      const wrapper = await mount()
      await button(wrapper, 'Lock now')!.trigger('click')

      expect(state.lockNow).toHaveBeenCalled()
      expect(dialog(wrapper).props('open')).toBe(false)
    })

    // The lock state has to be read before offering to change it, or a device
    // that already has a PIN gets offered "Turn on".
    it('will not offer to enable before the lock state is known', async () => {
      state.status.value = 'unknown'
      const wrapper = await mount()

      expect(button(wrapper, 'Turn on')!.props('disabled')).toBe(true)
    })

    it('locks every control while a lock operation runs', async () => {
      state.enabled.value = true
      state.busy.value = true
      const wrapper = await mount()

      for (const label of ['Lock now', 'Change PIN', 'Turn off']) {
        expect(button(wrapper, label)!.props('disabled')).toBe(true)
      }
    })
  })

  describe('confirming', () => {
    it.each([
      ['enable', 'App Lock is on — your stored keys are sealed under your PIN'],
      ['change', 'PIN updated'],
      ['disable', 'App Lock is off']
    ])('confirms a completed %s with its own message', async (mode, title) => {
      state.enabled.value = mode !== 'enable'
      const wrapper = await mount()
      const label = mode === 'enable' ? 'Turn on' : mode === 'change' ? 'Change PIN' : 'Turn off'
      await button(wrapper, label)!.trigger('click')

      dialog(wrapper).vm.$emit('done')
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success', title }))
    })

    // The lock screen itself suppresses toasts; this one has to get through.
    it('forces the confirmation through', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Turn on')!.trigger('click')

      dialog(wrapper).vm.$emit('done')
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ force: true }))
    })
  })

  describe('auto-lock', () => {
    // A walked-away device is the case the lock exists for; the setting is
    // meaningless before there is a PIN.
    it('appears only once the lock is on', async () => {
      const off = await mount()
      expect(off.findComponent({ name: 'USelect' }).exists()).toBe(false)

      state.enabled.value = true
      const on = await mount()
      expect(on.findComponent({ name: 'USelect' }).exists()).toBe(true)
    })

    it('offers every interval the lock supports, including never', async () => {
      state.enabled.value = true
      const wrapper = await mount()
      const items = wrapper.findComponent({ name: 'USelect' }).props('items') as { value: number, label: string }[]

      expect(items.map(i => i.value)).toEqual([...AUTO_LOCK_CHOICES])
      expect(items[0]!.label).toBe('Never')
      expect(items[1]!.label).toBe('After 1 min')
    })

    it('shows and saves the current interval', async () => {
      state.enabled.value = true
      state.autoLockMs.value = 300_000
      const wrapper = await mount()
      const select = wrapper.findComponent({ name: 'USelect' })

      expect(select.props('modelValue')).toBe(300_000)
      select.vm.$emit('update:modelValue', 900_000)
      expect(state.setAutoLock).toHaveBeenCalledWith(900_000)
    })

    it('locks the interval picker while an operation runs', async () => {
      state.enabled.value = true
      state.busy.value = true
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'USelect' }).props('disabled')).toBe(true)
    })
  })
})

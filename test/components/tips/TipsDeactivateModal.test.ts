// The confirm behind "turn off tips". Thin, but it is the only thing standing
// between a toast action and silently disabling a whole feature — so the two
// things worth pinning are that it is BOUND to the store's open flag (a local ref
// would leave the toast's action opening nothing) and that dismissing it does not
// disable anything.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TipsDeactivateModal from '~/components/tips/TipsDeactivateModal.vue'

const { open, disableTips } = vi.hoisted(() => ({
  open: { value: false },
  disableTips: vi.fn()
}))

mockNuxtImport('useTips', () => () => ({
  deactivateConfirmOpen: ref(open.value),
  disableTips
}))

beforeEach(() => {
  open.value = false
  vi.clearAllMocks()
})

const mount = () => mountSuspended(TipsDeactivateModal)
const modal = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UiConfirmModal' })

describe('TipsDeactivateModal', () => {
  it('stays closed until the store opens it', async () => {
    const wrapper = await mount()

    expect(modal(wrapper).props('open')).toBe(false)
  })

  it('opens from the store, so a toast action can raise it', async () => {
    open.value = true
    const wrapper = await mount()

    expect(modal(wrapper).props('open')).toBe(true)
  })

  // Turning tips off is invisible once done — the copy has to say where to undo it.
  it('says what stops and where to turn it back on', async () => {
    open.value = true
    const wrapper = await mount()

    expect(modal(wrapper).props('title')).toBe('Turn off tips?')
    expect(modal(wrapper).props('description')).toContain('Settings → General')
  })

  // It is a preference, not a deletion — warning, not error, and an explicit
  // "keep" rather than a bare Cancel.
  it('presents as a warning with a keep-them escape', async () => {
    open.value = true
    const wrapper = await mount()

    expect(modal(wrapper).props('confirmColor')).toBe('warning')
    expect(modal(wrapper).props('confirmLabel')).toBe('Turn off')
    expect(modal(wrapper).props('cancelLabel')).toBe('Keep tips')
  })

  it('disables tips only on confirm', async () => {
    open.value = true
    const wrapper = await mount()

    modal(wrapper).vm.$emit('update:open', false)
    expect(disableTips).not.toHaveBeenCalled()

    modal(wrapper).vm.$emit('confirm')
    expect(disableTips).toHaveBeenCalled()
  })
})

// Settings → Security, the two-factor card.
//
// The card itself collects no codes — every keypad lives in the enrol dialog — so
// what it actually promises is bookkeeping and honesty:
//
//   * enrolment is not treated as finished until a batch of recovery codes exists,
//     because "I turned on 2FA" plus a lost phone plus no codes is the support
//     ticket this card was written to prevent;
//   * 2FA on with zero codes left is shouted about rather than shown as a quiet 0;
//   * turning 2FA OFF asks first, and a refusal from the server leaves the account
//     exactly where it was.
//
// The Supabase-backed layers are mocked; useMfa has its own suite. The three
// dialogs are stubbed down to the one thing this card cares about — that it opened
// them with the right payload and reacted to their result.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import MfaSection from '~/components/account/MfaSection.vue'
import { registerNotifySink, type AppNotice } from '~/utils/notify'

const { generateMock, disableMock, refreshRecoveryMock } = vi.hoisted(() => ({
  generateMock: vi.fn(),
  disableMock: vi.fn(),
  refreshRecoveryMock: vi.fn(async () => {})
}))

const enrolled = ref(false)
const busy = ref(false)
const recovery = ref({ remaining: 0, total: 0, createdAt: null as string | null })

mockNuxtImport('useMfa', () => () => ({
  enrolled,
  busy,
  generateRecoveryCodes: generateMock,
  disable: disableMock,
  // The security-alerts plugin resets both layers on every auth change.
  reset: vi.fn()
}))

mockNuxtImport('useSecurityCenter', () => () => ({
  recovery,
  refreshRecovery: refreshRecoveryMock,
  onEvent: vi.fn(() => () => {}),
  startLive: vi.fn(),
  stopLive: vi.fn(),
  load: vi.fn(async () => {}),
  reset: vi.fn()
}))

/** Stand-ins for the three dialogs: they record what they were opened with and
 *  let the test play the part of the user finishing (or not) the flow. */
const EnrolDialogStub = defineComponent({
  name: 'AccountMfaEnrollDialog',
  props: { open: { type: Boolean, default: false } },
  emits: ['done', 'update:open'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'enrol-dialog', 'data-open': String(props.open) }, [
        h('button', { class: 'enrol-finish', onClick: () => emit('done') }, 'finish enrolment')
      ])
  }
})

const CodesDialogStub = defineComponent({
  name: 'AccountRecoveryCodesDialog',
  props: { open: { type: Boolean, default: false }, codes: { type: Array, default: () => [] } },
  setup(props) {
    return () =>
      h('div', { class: 'codes-dialog', 'data-open': String(props.open) }, (props.codes as string[]).join(','))
  }
})

const ConfirmStub = defineComponent({
  name: 'UiConfirmModal',
  props: {
    open: { type: Boolean, default: false },
    title: { type: String, default: '' },
    description: { type: String, default: '' },
    confirmLabel: { type: String, default: '' }
  },
  emits: ['confirm', 'update:open'],
  setup(props, { emit }) {
    return () =>
      h('div', { class: 'confirm-modal', 'data-open': String(props.open) }, [
        h('p', { class: 'confirm-title' }, props.title),
        h('p', { class: 'confirm-body' }, props.description),
        h('button', { class: 'confirm-go', onClick: () => emit('confirm') }, props.confirmLabel)
      ])
  }
})

const stubs = {
  AccountMfaEnrollDialog: EnrolDialogStub,
  AccountRecoveryCodesDialog: CodesDialogStub,
  UiConfirmModal: ConfirmStub
}

const mount = () => mountSuspended(MfaSection, { global: { stubs } })

const notices: AppNotice[] = []
const button = (w: VueWrapper, label: string) => w.findAll('button').find((b) => b.text().includes(label))
const codesDialog = (w: VueWrapper) => w.find('.codes-dialog')

beforeEach(() => {
  enrolled.value = false
  busy.value = false
  recovery.value = { remaining: 0, total: 0, createdAt: null }
  notices.length = 0
  registerNotifySink((n) => { notices.push(n) })
  generateMock.mockReset().mockResolvedValue({ codes: ['aaaa-1111', 'bbbb-2222'] })
  disableMock.mockReset().mockResolvedValue({})
  refreshRecoveryMock.mockClear()
})

describe('AccountMfaSection — reporting state', () => {
  it('reads Off, offers set-up and explains the codes before they exist', async () => {
    const w = await mount()
    expect(w.text()).toContain('Two-factor authentication')
    expect(w.text()).toContain('Off')
    expect(button(w, 'Turn on')).toBeTruthy()
    expect(button(w, 'Turn off')).toBeUndefined()
    // No count to show yet — an explainer instead of an empty recovery panel.
    expect(w.text()).toContain('They are your way back in if you lose the device')
    expect(w.text()).not.toContain('still unused')
  })

  it('says what a second factor does and does not cover', async () => {
    const w = await mount()
    expect(w.text()).toContain('Every sign-in on every device asks for a code')
    expect(w.text()).toContain('your stored API keys stay sealed until a code is entered')
    // The limit, named rather than left to be discovered.
    expect(w.text()).toContain('that is what App Lock is for')
  })

  it('reads On with the remaining codes once a factor exists', async () => {
    enrolled.value = true
    recovery.value = { remaining: 8, total: 10, createdAt: '2026-07-01T00:00:00Z' }
    const w = await mount()
    expect(w.text()).toContain('On')
    expect(w.text()).toContain('8 of 10 still unused.')
    expect(button(w, 'New codes')).toBeTruthy()
    expect(button(w, 'Turn off')).toBeTruthy()
    expect(button(w, 'Turn on')).toBeUndefined()
  })

  it('shouts when 2FA is on with nothing left to recover with', async () => {
    enrolled.value = true
    recovery.value = { remaining: 0, total: 10, createdAt: '2026-07-01T00:00:00Z' }
    const w = await mount()
    expect(w.text()).toContain('No codes left.')
    expect(w.text()).toContain('losing your authenticator locks you out')
    // …and the button offers a fresh batch rather than a "regenerate" no-op.
    expect(button(w, 'Generate codes')).toBeTruthy()
  })

  it('holds both entry points shut while the factor layer is busy', async () => {
    busy.value = true
    const off = await mount()
    expect(button(off, 'Turn on')!.attributes('disabled')).toBeDefined()

    enrolled.value = true
    const on = await mount()
    expect(button(on, 'Turn off')!.attributes('disabled')).toBeDefined()
  })
})

describe('AccountMfaSection — recovery codes', () => {
  it('shows a generated batch once and refreshes the count', async () => {
    enrolled.value = true
    recovery.value = { remaining: 2, total: 10, createdAt: 'x' }
    const w = await mount()
    expect(codesDialog(w).attributes('data-open')).toBe('false')

    await button(w, 'New codes')!.trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.$nextTick()

    expect(generateMock).toHaveBeenCalledTimes(1)
    expect(codesDialog(w).attributes('data-open')).toBe('true')
    expect(codesDialog(w).text()).toBe('aaaa-1111,bbbb-2222')
    expect(refreshRecoveryMock).toHaveBeenCalledTimes(1)
  })

  it('says so and shows nothing when the batch could not be made', async () => {
    generateMock.mockResolvedValue({ error: 'rate limited' })
    enrolled.value = true
    recovery.value = { remaining: 2, total: 10, createdAt: 'x' }
    const w = await mount()

    await button(w, 'New codes')!.trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.$nextTick()

    expect(codesDialog(w).attributes('data-open')).toBe('false')
    expect(refreshRecoveryMock).not.toHaveBeenCalled()
    expect(notices.at(-1)).toMatchObject({
      level: 'error',
      title: 'Could not generate recovery codes',
      description: 'rate limited'
    })
  })
})

describe('AccountMfaSection — turning it on and off', () => {
  it('opens the enrol dialog, then hands over codes the moment enrolment lands', async () => {
    const w = await mount()
    expect(w.find('.enrol-dialog').attributes('data-open')).toBe('false')

    await button(w, 'Turn on')!.trigger('click')
    expect(w.find('.enrol-dialog').attributes('data-open')).toBe('true')
    expect(generateMock).not.toHaveBeenCalled()

    await w.find('.enrol-finish').trigger('click')
    await new Promise((r) => setTimeout(r, 0))
    await w.vm.$nextTick()

    expect(notices.some((n) => n.title === 'Two-factor authentication is on')).toBe(true)
    // Enrolment that stops before the codes is the one people regret.
    expect(generateMock).toHaveBeenCalledTimes(1)
    expect(codesDialog(w).attributes('data-open')).toBe('true')
  })

  it('asks before turning it off, and spells out what stops working', async () => {
    enrolled.value = true
    recovery.value = { remaining: 5, total: 10, createdAt: 'x' }
    const w = await mount()

    await button(w, 'Turn off')!.trigger('click')
    const confirm = w.find('.confirm-modal')
    expect(confirm.attributes('data-open')).toBe('true')
    expect(w.find('.confirm-title').text()).toBe('Turn off two-factor authentication?')
    expect(w.find('.confirm-body').text()).toContain('Any unused recovery codes stop working')
    expect(disableMock).not.toHaveBeenCalled()

    await w.find('.confirm-go').trigger('click')
    await new Promise((r) => setTimeout(r, 0))

    expect(disableMock).toHaveBeenCalledTimes(1)
    expect(refreshRecoveryMock).toHaveBeenCalledTimes(1)
    expect(notices.some((n) => n.level === 'warn' && n.title === 'Two-factor authentication is off')).toBe(true)
  })

  it('leaves the account alone when the server refuses to disable', async () => {
    disableMock.mockResolvedValue({ error: 'needs a fresh sign-in' })
    enrolled.value = true
    const w = await mount()

    await button(w, 'Turn off')!.trigger('click')
    await w.find('.confirm-go').trigger('click')
    await new Promise((r) => setTimeout(r, 0))

    expect(refreshRecoveryMock).not.toHaveBeenCalled()
    expect(notices.some((n) => n.title === 'Two-factor authentication is off')).toBe(false)
    expect(notices.at(-1)).toMatchObject({
      level: 'error',
      title: 'Could not turn off two-factor authentication',
      description: 'needs a fresh sign-in'
    })
  })
})

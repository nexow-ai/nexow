// CallHost is mounted at the app ROOT (app.vue), so a crash here takes the whole app down —
// these tests are the boot safety net as much as the behaviour check:
//   * it renders NOTHING (and starts no listener) when calls aren't configured or nobody is
//     signed in;
//   * an incoming ring shows who is calling and answers / declines through the right calls,
//     and is hidden while you are already in a call;
//   * an open call shows its phase, the controls, and — always — a banner when Kwami is in it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CallHostComponent from '~/components/account/CallHost.vue'

const s = vi.hoisted(() => ({
  configured: true,
  userId: null as unknown,
  incoming: null as unknown,
  start: vi.fn(), stop: vi.fn(), drop: vi.fn(),
  accept: vi.fn(async () => {}), hangup: vi.fn(async () => {}), setKwamiMode: vi.fn(async () => {}),
  decline: vi.fn(async () => ({})),
  notifyOs: vi.fn(),
  call: {} as Record<string, any>
}))
s.userId = ref<string | null>(null)
s.incoming = ref<any[]>([])

vi.mock('~/composables/community/useCall', () => ({
  callsConfigured: () => s.configured,
  useCall: () => s.call
}))
vi.mock('~/composables/community/useIncomingCalls', () => ({
  useIncomingCalls: () => ({ incoming: s.incoming, start: s.start, stop: s.stop, drop: s.drop })
}))
vi.mock('~/community/calls/callApi', () => ({ declineCall: s.decline }))
mockNuxtImport('useAuth', () => () => ({ userId: s.userId }))
mockNuxtImport('useOsNotifications', () => () => ({ notifyOs: s.notifyOs }))

const resetCall = (over: Record<string, unknown> = {}) => {
  s.call = {
    phase: ref('idle'), error: ref(null), callId: ref(null), media: ref('audio'), kind: ref('dm'), isCaller: ref(false),
    kwamiMode: ref('off'), kwamiReplies: ref([]), micOn: ref(true), cameraOn: ref(false), screenOn: ref(false),
    tiles: ref([]), people: ref({}), startedAt: ref(null), busy: ref(false),
    accept: s.accept, hangup: s.hangup, setKwamiMode: s.setKwamiMode,
    toggleMic: vi.fn(), toggleCamera: vi.fn(), toggleScreen: vi.fn(), dismiss: vi.fn(),
    ...over
  }
}

// mountSuspended never unmounts: a leftover instance keeps watching the shared ring list and
// would raise its own banner, so every mount here is torn down after the test.
const mounted: Array<{ unmount: () => void }> = []
const mountHost = async () => {
  const w = await mountSuspended(CallHostComponent)
  mounted.push(w)
  return w
}
afterEach(() => { for (const w of mounted.splice(0)) w.unmount() })

const ring = { callId: 'c1', kind: 'dm', media: 'video', initiatorId: 'u2', name: 'Ada', avatarUrl: null, groupId: null }

beforeEach(() => {
  vi.clearAllMocks()
  s.configured = true
  ;(s.userId as { value: unknown }).value = 'me'
  ;(s.incoming as { value: unknown[] }).value = []
  resetCall()
})

describe('CallHost', () => {
  it('renders nothing and starts nothing when calls are not configured', async () => {
    s.configured = false
    const w = await mountHost()
    expect(w.text()).toBe('')
    expect(s.start).not.toHaveBeenCalled()
  })

  it('listens for rings while signed in and stops when signed out', async () => {
    await mountHost()
    expect(s.start).toHaveBeenCalled()
    ;(s.userId as { value: unknown }).value = null
    await new Promise((r) => setTimeout(r, 0))
    expect(s.stop).toHaveBeenCalled()
  })

  it('shows an incoming ring and answers / declines it', async () => {
    ;(s.incoming as { value: unknown[] }).value = [ring]
    const w = await mountHost()
    expect(w.text()).toContain('Ada')
    await w.find('button[aria-label="Answer with video"]').trigger('click')
    expect(s.drop).toHaveBeenCalledWith('c1')
    expect(s.accept).toHaveBeenCalledWith('c1', true, [{ id: 'u2', name: 'Ada', avatarUrl: null }], 'dm')
    await w.find('button[aria-label="Decline"]').trigger('click')
    expect(s.decline).toHaveBeenCalledWith('c1')
  })

  it('raises one OS banner per new ring (the hidden-tab case)', async () => {
    const w = await mountHost()
    ;(s.incoming as { value: unknown[] }).value = [ring]
    await w.vm.$nextTick()
    ;(s.incoming as { value: unknown[] }).value = [{ ...ring }]
    await w.vm.$nextTick()
    expect(s.notifyOs).toHaveBeenCalledTimes(1)
    expect(s.notifyOs).toHaveBeenCalledWith('Ada', 'Video calling you…', { tag: 'call-c1' })
  })

  it('hides rings while you are already in a call', async () => {
    ;(s.incoming as { value: unknown[] }).value = [ring]
    resetCall({ busy: ref(true), phase: ref('active') })
    const w = await mountHost()
    expect(w.find('[role="alertdialog"]').exists()).toBe(false)
  })

  it('shows the controls of an open call, and a banner whenever Kwami is in it', async () => {
    resetCall({ phase: ref('active'), kwamiMode: ref('notes'), busy: ref(true) })
    const w = await mountHost()
    expect(w.find('button[aria-label="Hang up"]').exists()).toBe(true)
    expect(w.find('[role="status"]').text()).toContain('transcribed')
    await w.find('button[aria-label="Hang up"]').trigger('click')
    expect(s.hangup).toHaveBeenCalled()
  })

  it('shows no Kwami banner when it is not in the call', async () => {
    resetCall({ phase: ref('active'), busy: ref(true) })
    const w = await mountHost()
    expect(w.text()).not.toContain('transcribed')
  })

  it('shows Kwami\'s private reply to me', async () => {
    resetCall({ phase: ref('active'), busy: ref(true), kwamiMode: ref('silent'), kwamiReplies: ref([{ id: 1, text: 'Task added.' }]) })
    const w = await mountHost()
    expect(w.text()).toContain('Task added.')
    expect(w.text()).toContain('only you see this')
  })
})

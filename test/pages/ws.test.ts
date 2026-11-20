// The page a privately sent widget's link opens (/ws/<id>, 0156). It has no
// public half, so each state is one of: ask to sign in, "not available" (never
// yours, or taken back — the same thing to RLS), the sender's view, or the
// recipient's offer — where nothing is added until they press the button, and
// pressing it hands off to the canvas at `/?widget=<new id>`.
//
// Neither party is shown the sender's prompt (0158), and both can run the
// widget: the sender their original while it exists, the snapshot otherwise.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { ref } from 'vue'
import WidgetSharePage from '~/pages/ws/[id].vue'
import { WidgetShareError, type WidgetDirectShare } from '~/composables/share/useWidgetDirectShare'
import { getWidgetRecord } from '~/widgets/db'

enableAutoUnmount(afterEach)

const ID = '11111111-2222-4333-8444-555555555555'

const m = vi.hoisted(() => ({
  load: vi.fn(),
  accept: vi.fn(),
  hasOwnWidget: vi.fn(),
  openAuth: vi.fn(),
  navigateTo: vi.fn(),
  notify: vi.fn(),
  ensure: vi.fn(async () => {}),
  decline: vi.fn(),
  declined: [] as string[],
  viewer: { value: 'me' as string | null },
  cloud: true
}))

mockNuxtImport('useRoute', () => () => ({ path: `/ws/${ID}`, params: { id: ID }, query: {} }))
mockNuxtImport('useAuth', () => () => ({
  userId: ref(m.viewer.value),
  isAuthenticated: ref(!!m.viewer.value)
}))
mockNuxtImport('useWidgetShareInvites', () => () => ({
  declinedIds: ref(m.declined),
  ensure: m.ensure,
  decline: m.decline
}))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: m.openAuth }))
mockNuxtImport('navigateTo', () => m.navigateTo)
vi.mock('~/composables/share/useWidgetDirectShare', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/share/useWidgetDirectShare')>()),
  useWidgetDirectShare: () => ({ load: m.load, accept: m.accept, hasOwnWidget: m.hasOwnWidget })
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: m.notify
}))
vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  isCloudMode: () => m.cloud
}))

function share(over: Partial<WidgetDirectShare> = {}): WidgetDirectShare {
  return {
    id: ID,
    senderId: 'alice',
    recipientId: 'me',
    sourceWidgetId: 'w-original',
    title: 'Revenue monitor',
    code: 'export function render() {}',
    files: [],
    createdAt: '2026-09-28T10:00:00Z',
    acceptedAt: null,
    acceptedWidgetId: null,
    sender: { id: 'alice', username: 'alice', display_name: 'Alice', avatar_url: null },
    recipient: null,
    ...over
  }
}

async function settle(wrapper: { vm: { $nextTick: () => Promise<unknown> } }) {
  for (let i = 0; i < 6; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

async function mountPage() {
  const wrapper = await mountSuspended(WidgetSharePage, {
    global: {
      stubs: {
        AccountAuthModal: true,
        AccountProfileHeaderMenu: true,
        WidgetsRuntime: { props: ['code', 'widgetId'], template: '<div data-runtime :data-widget-id="widgetId">{{ code }}</div>' }
      }
    }
  })
  await settle(wrapper)
  return wrapper
}

function button(wrapper: Awaited<ReturnType<typeof mountPage>>, label: string) {
  const found = wrapper.findAll('button').find((b) => b.text().includes(label))
  if (!found) throw new Error(`no button "${label}" in: ${wrapper.findAll('button').map((b) => b.text()).join(' | ')}`)
  return found
}

const stateOf = (wrapper: Awaited<ReturnType<typeof mountPage>>) =>
  wrapper.find('[data-state]').attributes('data-state')

describe('/ws/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.viewer.value = 'me'
    m.cloud = true
    m.load.mockResolvedValue(share())
    m.accept.mockResolvedValue('widget-9')
    m.hasOwnWidget.mockResolvedValue(false)
    m.navigateTo.mockResolvedValue(undefined)
    m.declined = []
    m.decline.mockResolvedValue({ ok: true })
  })

  it('asks a signed-out visitor to sign in, and reads nothing', async () => {
    m.viewer.value = null
    const wrapper = await mountPage()
    expect(stateOf(wrapper)).toBe('signed-out')
    expect(m.load).not.toHaveBeenCalled()
    await button(wrapper, 'Sign in').trigger('click')
    expect(m.openAuth).toHaveBeenCalledWith('email')
  })

  it('shows the recipient who sent it and its title, never a prompt, and the code only on request', async () => {
    // Behaviour changed with 0158: the page used to show the sender's prompt
    // under "Built from". A row from a backend without 0158 may still carry
    // one; the page must not show it.
    m.load.mockResolvedValue({ ...share(), prompt: 'A revenue chart for this month' })
    const wrapper = await mountPage()
    expect(m.load).toHaveBeenCalledWith(ID)
    expect(stateOf(wrapper)).toBe('ready')
    const text = wrapper.text()
    expect(text).toContain('Sent privately by Alice')
    expect(text).toContain('Revenue monitor')
    expect(text).not.toContain('A revenue chart for this month')
    expect(text).not.toContain('Built from')
    // The code is readable, folded away until asked for.
    expect(text).not.toContain('export function render() {}')
    await button(wrapper, 'Show code').trigger('click')
    expect(wrapper.text()).toContain('export function render() {}')
    // An offer, not a write: nothing is accepted by opening the page.
    expect(m.accept).not.toHaveBeenCalled()
  })

  it('adds it, then opens the canvas on the new widget with a full load', async () => {
    const wrapper = await mountPage()
    await button(wrapper, 'Add to my widgets').trigger('click')
    await settle(wrapper)
    expect(m.accept).toHaveBeenCalledWith(ID)
    expect(m.navigateTo).toHaveBeenCalledWith('/?widget=widget-9', { external: true })
  })

  it('in privacy mode, files the same copy on this device before opening it', async () => {
    // Local mode never reads user_docs, so the server-side copy would not reach
    // the canvas; the page files it under the id the server chose.
    m.cloud = false
    const id = '0c0c0c0c-1111-4222-8333-444444444444'
    m.accept.mockResolvedValue(id)
    const wrapper = await mountPage()
    await button(wrapper, 'Add to my widgets').trigger('click')
    await vi.waitFor(() => expect(m.navigateTo).toHaveBeenCalled())
    const rec = await getWidgetRecord(id)
    expect(rec?.versions[0]?.code).toBe('export function render() {}')
    // Never the sender's prompt, even on this device (0158).
    expect(rec?.versions[0]?.prompt).toBe('')
  })

  it('an already-added share opens the copy instead of offering another', async () => {
    m.load.mockResolvedValue(share({ acceptedWidgetId: 'widget-9', acceptedAt: '2026-09-29T10:00:00Z' }))
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain('Already in your widgets.')
    await button(wrapper, 'Open in my widgets').trigger('click')
    await settle(wrapper)
    expect(m.navigateTo).toHaveBeenCalledWith('/?widget=widget-9', { external: true })
  })

  it('lets the recipient run the snapshot inline without adding it', async () => {
    const wrapper = await mountPage()
    expect(wrapper.find('[data-runtime]').exists()).toBe(false)
    await button(wrapper, 'Run').trigger('click')
    await settle(wrapper)
    const runtime = wrapper.find('[data-runtime]')
    expect(runtime.exists()).toBe(true)
    expect(runtime.attributes('data-widget-id')).toBe(`share:${ID}`)
    // Running is not accepting, and the recipient's run never looks for the
    // sender's original.
    expect(m.accept).not.toHaveBeenCalled()
    expect(m.hasOwnWidget).not.toHaveBeenCalled()
    await button(wrapper, 'Close').trigger('click')
    await settle(wrapper)
    expect(wrapper.find('[data-runtime]').exists()).toBe(false)
  })

  it('runs the sender\'s original widget on the canvas while it exists', async () => {
    m.viewer.value = 'alice'
    m.hasOwnWidget.mockResolvedValue(true)
    const wrapper = await mountPage()
    await button(wrapper, 'Run').trigger('click')
    await settle(wrapper)
    expect(m.hasOwnWidget).toHaveBeenCalledWith('w-original')
    expect(m.navigateTo).toHaveBeenCalledWith('/?widget=w-original', { external: true })
    expect(wrapper.find('[data-runtime]').exists()).toBe(false)
  })

  it('runs the snapshot for a sender whose original is gone, and says so', async () => {
    m.viewer.value = 'alice'
    m.hasOwnWidget.mockResolvedValue(false)
    const wrapper = await mountPage()
    await button(wrapper, 'Run').trigger('click')
    await settle(wrapper)
    expect(m.navigateTo).not.toHaveBeenCalled()
    expect(wrapper.find('[data-runtime]').exists()).toBe(true)
    expect(wrapper.text()).toContain('this runs the copy you sent')
  })

  it('shows the sender who it went to, with no button to add it', async () => {
    m.viewer.value = 'alice'
    m.load.mockResolvedValue(share({
      recipient: { id: 'me', username: 'bob', display_name: 'Bob', avatar_url: null }
    }))
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain('You sent this widget privately')
    expect(wrapper.text()).toContain('Sent to Bob')
    expect(wrapper.text()).toContain("Bob hasn't added it yet.")
    expect(wrapper.findAll('button').some((b) => b.text().includes('Add to my widgets'))).toBe(false)
  })

  it('says "not available" for a share that is gone or someone else\'s', async () => {
    m.load.mockResolvedValue(null)
    const wrapper = await mountPage()
    expect(stateOf(wrapper)).toBe('not-found')
    expect(wrapper.text()).toContain('This widget is not available')
  })

  it('lets the recipient decline, through the store the inbox and the messages read', async () => {
    const wrapper = await mountPage()
    await button(wrapper, 'Decline').trigger('click')
    await settle(wrapper)
    expect(m.decline).toHaveBeenCalledWith(ID)
    expect(m.accept).not.toHaveBeenCalled()
    expect(stateOf(wrapper)).toBe('not-found')
  })

  it('tells a share the viewer declined apart from one that was taken back', async () => {
    m.declined = [ID]
    m.load.mockResolvedValue(null)
    const wrapper = await mountPage()
    expect(stateOf(wrapper)).toBe('not-found')
    expect(wrapper.text()).toContain('You declined this widget')
    expect(wrapper.text()).not.toContain('This widget is not available')
  })

  it('keeps the offer when declining fails, and offers no Decline to the sender or once added', async () => {
    m.decline.mockResolvedValue({ ok: false, problem: 'network' })
    const wrapper = await mountPage()
    await button(wrapper, 'Decline').trigger('click')
    await settle(wrapper)
    expect(stateOf(wrapper)).toBe('ready')
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))

    m.load.mockResolvedValue(share({ acceptedWidgetId: 'widget-9', acceptedAt: '2026-09-28T11:00:00Z' }))
    const added = await mountPage()
    expect(added.findAll('button').some((b) => b.text().includes('Decline'))).toBe(false)

    m.viewer.value = 'alice'
    m.load.mockResolvedValue(share({ recipient: { id: 'me', username: 'me', display_name: 'Me', avatar_url: null } }))
    const mine = await mountPage()
    expect(mine.findAll('button').some((b) => b.text().includes('Decline'))).toBe(false)
  })

  it('says so plainly when the backend does not have private shares yet', async () => {
    m.load.mockRejectedValue(new WidgetShareError('unavailable'))
    const wrapper = await mountPage()
    expect(stateOf(wrapper)).toBe('error')
    expect(wrapper.text()).toContain("isn't available on this server yet")
  })

  it('offers a retry after a network failure', async () => {
    m.load.mockRejectedValueOnce(new WidgetShareError('network'))
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain("Couldn't reach Nexow")
    await button(wrapper, 'Try again').trigger('click')
    await settle(wrapper)
    expect(stateOf(wrapper)).toBe('ready')
  })

  it('a share taken back between opening and adding turns into "not available"', async () => {
    m.accept.mockRejectedValue(new WidgetShareError('notFound'))
    const wrapper = await mountPage()
    await button(wrapper, 'Add to my widgets').trigger('click')
    await settle(wrapper)
    expect(stateOf(wrapper)).toBe('not-found')
    expect(m.navigateTo).not.toHaveBeenCalled()
  })

  it('a failed add says why and stays on the page', async () => {
    m.accept.mockRejectedValue(new WidgetShareError('network'))
    const wrapper = await mountPage()
    await button(wrapper, 'Add to my widgets').trigger('click')
    await settle(wrapper)
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', title: "Couldn't add this widget." }))
    expect(stateOf(wrapper)).toBe('ready')
  })
})

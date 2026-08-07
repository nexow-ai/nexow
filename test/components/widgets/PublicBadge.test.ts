import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { computed, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsPublicBadge from '~/components/widgets/PublicBadge.vue'

// PublicBadge is the header DISCLOSURE for widgets whose code touches ctx.room
// (the audience-scoped shared live board, 0127) and/or ctx.wallet (USDC transfer
// proposals). It is the one surface that makes the risks legible BEFORE anything
// happens, so what this file protects is the honesty of that disclosure:
//
//   * Shown only when the active code ACTUALLY uses the capability — a blanket
//     badge on every widget would train users to ignore it (UsageBadge stance).
//   * The wallet warning (and its dot on the badge itself) appears exactly when
//     the code can propose transactions, never as decoration.
//   * The audience line reflects the server's widget_room_info verdict — the
//     popover must say "The host's friends" when that is who can see the board,
//     and admit the room is inactive when there is none.
//   * The owner's controls drive widget_room_configure with the lineage id and
//     the exact audience/tag picked — a mis-sent audience silently re-scopes who
//     can read the shared board.
//   * "Leave session" both revokes the device's join grant AND rebuilds the
//     frame, so presence drops immediately instead of at the next reload.
//
// Copy is asserted against the real EN strings (read via fs — locale JSON
// imports are ASTs under vitest) because this badge IS its wording.

const EN = JSON.parse(
  readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')
).widget.publicBadge as Record<string, any>

// ---- controllable widget records (what check() scans) -----------------------
const dbState = {
  code: '' as string,
  lineage: 'lin-1' as string | null
}
vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async (id: string) => ({
    id,
    lineage: dbState.lineage ? { id: dbState.lineage } : undefined
  })),
  getActiveVersion: vi.fn(async () => ({ code: dbState.code }))
}))

// ---- viewer consents (join grant) ------------------------------------------
const grantState = ref<Record<string, { room: boolean; walletAddress: boolean }>>({})
const revoke = vi.fn((id: string) => {
  const next = { ...grantState.value }
  delete next[id]
  grantState.value = next
})
vi.mock('~/composables/widgets/useWidgetRoomGrants', () => ({
  useWidgetRoomGrants: () => ({
    grants: (id: string) =>
      computed(() => grantState.value[id] ?? { room: false, walletAddress: false }),
    has: vi.fn(),
    grant: vi.fn(),
    revoke
  })
}))

// ---- frame rebuild ----------------------------------------------------------
const rerender = vi.fn()
vi.mock('~/composables/widgets/useWidgetRerender', () => ({
  useWidgetRerender: () => ({ revs: ref({}), rev: () => 0, rerender })
}))

// ---- the owner's friend-tag groups (audience chips) -------------------------
const usedTags = ref<string[]>([])
const ensureLoaded = vi.fn(async () => {})
vi.mock('~/composables/community/useFriendTags', () => ({
  useFriendTags: () => ({ usedTags, ensureLoaded })
}))

// ---- supabase rpc (widget_room_info / widget_room_configure) ----------------
const rpcState = {
  info: null as Record<string, unknown> | null,
  configureResult: null as Record<string, unknown> | null,
  configureError: null as { message: string } | null
}
const rpc = vi.fn(async (fn: string, _args?: Record<string, unknown>) => {
  if (fn === 'widget_room_info') return { data: rpcState.info, error: null }
  if (fn === 'widget_room_configure') {
    return rpcState.configureError
      ? { data: null, error: rpcState.configureError }
      : { data: rpcState.configureResult ?? rpcState.info, error: null }
  }
  return { data: null, error: null }
})
mockNuxtImport('useSupabaseClient', () => () => ({ rpc }))

// UPopover renders trigger + hover content; the stub inlines BOTH slots so the
// popover body is queryable without simulating hover.
const stubs = {
  UPopover: {
    props: ['mode', 'content', 'ui', 'openDelay', 'closeDelay'],
    emits: ['update:open'],
    template:
      '<div data-testid="public-badge"><slot /><div class="pop-content"><slot name="content" /></div></div>'
  },
  // Real <button> so label text and @click survive (a bare `true` stub swallows both).
  UButton: {
    props: ['disabled', 'loading', 'label', 'icon', 'size', 'color', 'variant'],
    emits: ['click'],
    template:
      '<button :disabled="disabled || loading" v-bind="$attrs" @click="$emit(\'click\')">{{ label }}<slot /></button>'
  }
}

const settle = async () => {
  // check() awaits the db scan, then the info rpc — two macrotask hops.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

const mountBadge = async (widgets = [{ id: 'w1', title: 'Widget 1' }]) => {
  const wrapper = await mountSuspended(WidgetsPublicBadge, {
    props: { widgets },
    global: { stubs }
  })
  await settle()
  return wrapper
}

const buttonByText = (wrapper: Awaited<ReturnType<typeof mountBadge>>, text: string) =>
  wrapper.findAll('button').find((b) => b.text().trim() === text)

beforeEach(() => {
  dbState.code = ''
  dbState.lineage = 'lin-1'
  grantState.value = {}
  usedTags.value = []
  rpcState.info = null
  rpcState.configureResult = null
  rpcState.configureError = null
  vi.clearAllMocks()
})

describe('WidgetsPublicBadge', () => {
  it('renders nothing at all when the code touches neither ctx.room nor ctx.wallet', async () => {
    dbState.code = 'export function render(ctx) { return ctx.data.history({ symbol: "BTC" }) }'
    const wrapper = await mountBadge()

    expect(wrapper.find('[data-testid="public-badge"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('shows the badge with the disclosure title + shared-board copy when ctx.room is used', async () => {
    dbState.code = 'await ctx.room.put("scores", payload)'
    const wrapper = await mountBadge()

    expect(wrapper.find('[data-testid="public-badge"]').exists()).toBe(true)
    const content = wrapper.find('.pop-content')
    expect(content.text()).toContain(EN.title)
    expect(content.text()).toContain(EN.body)
    // Room-only code carries no transaction risk: no warning section, no dot.
    expect(content.text()).not.toContain(EN.walletTitle)
    expect(wrapper.find('span.bg-warning').exists()).toBe(false)
  })

  it('adds the wallet warning section and the warning dot only when ctx.wallet is used', async () => {
    dbState.code = 'await ctx.room.put("k", v); await ctx.wallet.proposeTransfer({ to, amount })'
    const both = await mountBadge()
    expect(both.find('span.bg-warning').exists()).toBe(true)
    expect(both.find('.pop-content').text()).toContain(EN.walletTitle)
    expect(both.find('.pop-content').text()).toContain(EN.walletBody)

    // Wallet-only code still gets the badge + warning, but no shared-board copy.
    dbState.code = 'const addr = await ctx.wallet.getAddress()'
    const walletOnly = await mountBadge()
    expect(walletOnly.find('span.bg-warning').exists()).toBe(true)
    expect(walletOnly.find('.pop-content').text()).toContain(EN.walletTitle)
    expect(walletOnly.find('.pop-content').text()).not.toContain(EN.body)
  })

  it('states the server-reported audience for an enabled room, and admits when there is none', async () => {
    dbState.code = 'ctx.room.onEvent(handle)'
    rpcState.info = {
      enabled: true,
      audience: 'friends',
      audienceTag: null,
      canJoin: true,
      canConfigure: false
    }
    const active = await mountBadge()
    expect(rpc).toHaveBeenCalledWith('widget_room_info', { p_lineage: 'lin-1' })
    expect(active.find('.pop-content').text()).toContain(EN.audienceLabel)
    expect(active.find('.pop-content').text()).toContain(EN.audienceFriends)
    expect(active.find('.pop-content').text()).not.toContain(EN.inactive)

    rpcState.info = {
      enabled: false,
      audience: null,
      audienceTag: null,
      canJoin: false,
      canConfigure: false
    }
    const inactive = await mountBadge()
    expect(inactive.find('.pop-content').text()).toContain(EN.inactive)
    expect(inactive.find('.pop-content').text()).not.toContain(EN.audienceLabel)
  })

  it('gives the owner working controls: toggle drives widget_room_configure, chips include friend-tag groups', async () => {
    dbState.code = 'ctx.room.put("state", s)'
    usedTags.value = ['close']
    rpcState.info = {
      enabled: true,
      audience: 'everyone',
      audienceTag: null,
      canJoin: true,
      canConfigure: true
    }
    const wrapper = await mountBadge()
    const content = wrapper.find('.pop-content')
    expect(content.text()).toContain(EN.owner.heading)

    // Audience row: the three fixed rungs plus a chip per tag the owner uses.
    for (const label of [EN.owner.everyone, EN.owner.followers, EN.owner.friends, '#close']) {
      expect(buttonByText(wrapper, label), `chip "${label}"`).toBeTruthy()
    }

    // Picking the friend-tag group sends the exact audience + tag for this lineage.
    rpcState.configureResult = { ...rpcState.info, audience: 'friend_tag', audienceTag: 'close' }
    await buttonByText(wrapper, '#close')!.trigger('click')
    await settle()
    expect(rpc).toHaveBeenCalledWith('widget_room_configure', {
      p_lineage: 'lin-1',
      p_enabled: true,
      p_audience: 'friend_tag',
      p_tag: 'close'
    })

    // The toggle now reads "Turn off" and disables the room, CARRYING THE TAG
    // with it: the RPC rejects a friend_tag audience with a null tag, so a
    // toggle that dropped it would leave the owner unable to switch their own
    // tag-scoped room off (or back on) at all.
    rpc.mockClear()
    rpcState.configureResult = { ...rpcState.info, enabled: false }
    await buttonByText(wrapper, EN.owner.disable)!.trigger('click')
    await settle()
    expect(rpc).toHaveBeenCalledWith('widget_room_configure', {
      p_lineage: 'lin-1',
      p_enabled: false,
      p_audience: 'friend_tag',
      p_tag: 'close'
    })
    // Disabled room flips the toggle to the enable affordance.
    expect(buttonByText(wrapper, EN.owner.enable)).toBeTruthy()
  })

  it('hides the owner controls from non-owners', async () => {
    dbState.code = 'ctx.room.put("state", s)'
    rpcState.info = {
      enabled: true,
      audience: 'everyone',
      audienceTag: null,
      canJoin: true,
      canConfigure: false
    }
    const wrapper = await mountBadge()
    expect(wrapper.find('.pop-content').text()).not.toContain(EN.owner.heading)
    expect(buttonByText(wrapper, EN.owner.disable)).toBeUndefined()
  })

  it('"Leave session" revokes the join grant AND rebuilds the widget frame', async () => {
    dbState.code = 'await ctx.room.join()'
    grantState.value = { w1: { room: true, walletAddress: false } }
    const wrapper = await mountBadge()

    const content = wrapper.find('.pop-content')
    expect(content.text()).toContain(EN.joined)
    const leave = buttonByText(wrapper, EN.leave)
    expect(leave).toBeTruthy()

    await leave!.trigger('click')
    expect(revoke).toHaveBeenCalledWith('w1')
    expect(rerender).toHaveBeenCalledWith('w1')

    // Consent withdrawn: the joined row disappears with the grant.
    await nextTick()
    expect(wrapper.find('.pop-content').text()).not.toContain(EN.joined)
  })
})

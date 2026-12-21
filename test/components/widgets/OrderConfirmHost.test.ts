// The consent gate between LLM-authored widget code and a live broker account —
// and, since Public widgets, everything else consequential a widget can ask of
// the host: joining a live shared room, revealing the wallet address, approving
// a real on-chain transfer.
//
// This is a security surface, so the properties matter more than the layout:
//
//   * IT LIVES IN THE HOST CHROME, mounted once at the app root, never inside a
//     widget iframe — a widget can neither fake it nor bypass it.
//   * IT IS NOT DISMISSIBLE and has no close button. The only exits are Cancel
//     and the confirm button, and BOTH resolve the pending promise, so a request
//     can never be left hanging (a widget awaiting it would sit forever).
//   * IT SHOWS WHAT WILL ACTUALLY HAPPEN. The venue, account, symbol, side, size
//     and price — or the room audience, or the transfer recipient and amount —
//     are the whole basis for informed consent; a field silently dropped is a
//     confirmation for an action the user did not read.
//   * ANY PATH THAT IS NOT THE CONFIRM BUTTON IS A DECLINE. Defensive by design.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OrderConfirmHost from '~/components/widgets/OrderConfirmHost.vue'

interface OrderRequest {
  kind?: string
  venue?: string
  account?: string
  symbol?: string
  side?: string
  units?: number
  type?: string
  price?: number
  // The widget asking (broker kinds), and the auto-trade consent kind.
  widgetId?: string
  maxOrdersPerRun?: number
  // Public-widget kinds (roomJoin / walletAddress / walletTransfer).
  widgetTitle?: string
  // A change on a connected account (connectorWrite).
  action?: string
  content?: string
  audience?: string | null
  ownerName?: string | null
  appName?: string | null
  to?: string
  amountUsdc?: number
  reason?: string
  // A Copilot app action (copilotAction).
  title?: string
  detail?: string
  danger?: boolean
  origin?: 'copilot'
  voiceConfirmable?: boolean
}

const { state } = vi.hoisted(() => ({
  state: {} as {
    current: Ref<OrderRequest | null>
    voiceListening: Ref<boolean>
    resolveCurrent: ReturnType<typeof vi.fn>
    registerConfirmHost: ReturnType<typeof vi.fn>
    unregister: ReturnType<typeof vi.fn>
  }
}))
state.current = ref<OrderRequest | null>(null)
state.voiceListening = ref(false)
state.resolveCurrent = vi.fn()
// The host announces itself on mount so requests raised on a route without one
// are declined rather than left hanging — see useOrderConfirm.
state.unregister = vi.fn()
state.registerConfirmHost = vi.fn(() => state.unregister)

// The auto-trade consent the dialog grants (WidgetRecord.autoTrade, via ~/widgets/autoTrade).
const autoTrade = vi.hoisted(() => ({ allow: vi.fn(async (_id: string) => undefined) }))
vi.mock('~/widgets/autoTrade', () => ({ allowAutoTrade: autoTrade.allow }))

vi.mock('~/composables/widgets/useOrderConfirm', () => ({
  useOrderConfirm: () => ({
    current: state.current,
    hasPending: computed(() => !!state.current.value),
    voiceListening: state.voiceListening,
    resolveCurrent: state.resolveCurrent,
    registerConfirmHost: state.registerConfirmHost
  })
}))

const order = (over: Partial<OrderRequest> = {}): OrderRequest => ({
  venue: 'Binance',
  symbol: 'BTCUSDT',
  side: 'buy',
  units: 0.5,
  type: 'market',
  ...over
})

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.current.value = null
  state.voiceListening.value = false
  vi.clearAllMocks()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(OrderConfirmHost, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

/** UiModal teleports its body. */
const body = () => document.body
const clickButton = (label: string) => {
  const button = [...body().querySelectorAll('button')].find(b => b.textContent?.trim() === label)
  button!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}
/** The confirmation table, label → value. */
function fields(): Record<string, string> {
  const out: Record<string, string> = {}
  const terms = [...body().querySelectorAll('dt')]
  const defs = [...body().querySelectorAll('dd')]
  terms.forEach((dt, i) => {
    out[dt.textContent!.trim()] = defs[i]?.textContent?.trim() ?? ''
  })
  return out
}

describe('OrderConfirmHost', () => {
  it('stays out of the way until a widget asks for something', async () => {
    await mount()

    expect(body().textContent).not.toContain('Confirm order')
  })

  it('raises itself the moment a request arrives', async () => {
    const wrapper = await mount()
    state.current.value = order()
    await wrapper.vm.$nextTick()

    expect(body().textContent).toContain('Confirm order')
  })

  describe('what the user is shown', () => {
    it('spells out that this is real money', async () => {
      const wrapper = await mount()
      state.current.value = order()
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('real funds')
      expect(body().textContent).toContain('place a live order')
      expect(body().textContent).toContain('confirm only if you initiated it')
    })

    // Consent is only informed if the terms are on screen.
    it('lists every field of the order', async () => {
      const wrapper = await mount()
      state.current.value = order({ account: 'main', price: 62000 })
      await wrapper.vm.$nextTick()

      expect(fields()).toEqual({
        Venue: 'Binance',
        Account: 'main',
        Symbol: 'BTCUSDT',
        Side: 'buy',
        Units: '0.5',
        Type: 'market',
        Price: '62000'
      })
    })

    // A market order has no price and a single-account venue has no account —
    // rendering those rows empty would read as missing data.
    it('omits the fields this request does not carry', async () => {
      const wrapper = await mount()
      state.current.value = { venue: 'Binance', symbol: 'BTCUSDT' }
      await wrapper.vm.$nextTick()

      expect(Object.keys(fields())).toEqual(['Venue', 'Symbol'])
    })

    // Zero units and a zero price are real values, not absent ones — swallowing
    // them as falsy would hide the size of the order being confirmed.
    it('shows a zero size or price rather than hiding it', async () => {
      const wrapper = await mount()
      state.current.value = order({ units: 0, price: 0 })
      await wrapper.vm.$nextTick()

      expect(fields().Units).toBe('0')
      expect(fields().Price).toBe('0')
    })

    // Closing a position is not placing one; the same dialog wording would have
    // the user confirming the wrong action.
    it('reframes itself for a close-position request', async () => {
      const wrapper = await mount()
      state.current.value = order({ kind: 'closePosition' })
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Confirm close position')
      expect(body().textContent).toContain('close a position')
      expect(body().textContent).not.toContain('place a live order')
    })
  })

  describe('the decision', () => {
    it('confirms only through the confirm button', async () => {
      const wrapper = await mount()
      state.current.value = order()
      await wrapper.vm.$nextTick()

      clickButton('Place order')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })

    it('labels the confirm button after the action it performs', async () => {
      const wrapper = await mount()
      state.current.value = order({ kind: 'closePosition' })
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Close position')
      clickButton('Close position')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })

    it('declines on Cancel', async () => {
      const wrapper = await mount()
      state.current.value = order()
      await wrapper.vm.$nextTick()

      clickButton('Cancel')
      expect(state.resolveCurrent).toHaveBeenCalledWith(false)
    })

    // The widget is awaiting this promise; an unresolved dialog hangs it forever.
    // Every exit resolves, and anything that is not the confirm button declines.
    it('treats any other way out as a decline', async () => {
      const wrapper = await mount()
      state.current.value = order()
      await wrapper.vm.$nextTick()

      wrapper.findComponent({ name: 'UiModal' }).vm.$emit('update:open', false)
      expect(state.resolveCurrent).toHaveBeenCalledWith(false)
    })

    // A stray "opened" event must not be read as consent.
    it('does not resolve on an open event', async () => {
      const wrapper = await mount()
      state.current.value = order()
      await wrapper.vm.$nextTick()

      wrapper.findComponent({ name: 'UiModal' }).vm.$emit('update:open', true)
      expect(state.resolveCurrent).not.toHaveBeenCalled()
    })
  })

  // With several trading widgets on screen, "a widget" is not enough to consent to:
  // the dialog names the one asking, and lets the user stop being asked by it.
  describe('which widget is trading, and "don\'t ask again"', () => {
    const flush = () => new Promise((r) => setTimeout(r, 0))
    const remember = () => body().querySelector('button[role="checkbox"]') as HTMLElement | null

    it('names the widget first, in the table and in the sentence', async () => {
      const wrapper = await mount()
      state.current.value = order({ widgetId: 'w-1', widgetTitle: 'BTC Desk' })
      await wrapper.vm.$nextTick()

      expect(Object.keys(fields())[0]).toBe('Widget')
      expect(fields().Widget).toBe('BTC Desk')
      expect(body().textContent).toContain('BTC Desk is requesting to')
    })

    it('offers "don\'t ask again" only for a widget\'s own order — never the Copilot\'s', async () => {
      const wrapper = await mount()
      state.current.value = order({ widgetId: 'w-1', widgetTitle: 'BTC Desk' })
      await wrapper.vm.$nextTick()
      expect(remember()).not.toBeNull()

      state.current.value = order({ widgetId: 'w-1', widgetTitle: 'BTC Desk', origin: 'copilot' })
      await wrapper.vm.$nextTick()
      expect(remember()).toBeNull()

      state.current.value = order()
      await wrapper.vm.$nextTick()
      expect(remember()).toBeNull()
    })

    it('ticking it shows the risk warning, and confirming grants the widget auto-trading BEFORE answering', async () => {
      const wrapper = await mount()
      state.current.value = order({ widgetId: 'w-1', widgetTitle: 'BTC Desk' })
      await wrapper.vm.$nextTick()
      expect(body().querySelector('[data-testid="auto-trade-risk"]')).toBeNull()

      remember()!.click()
      await wrapper.vm.$nextTick()
      expect(body().querySelector('[data-testid="auto-trade-risk"]')?.textContent).toContain('BTC Desk')

      clickButton('Place order')
      await flush()
      expect(autoTrade.allow).toHaveBeenCalledWith('w-1')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
      expect(autoTrade.allow.mock.invocationCallOrder[0]!).toBeLessThan(state.resolveCurrent.mock.invocationCallOrder[0]!)
    })

    it('a plain confirm grants nothing', async () => {
      const wrapper = await mount()
      state.current.value = order({ widgetId: 'w-1', widgetTitle: 'BTC Desk' })
      await wrapper.vm.$nextTick()

      clickButton('Place order')
      await flush()
      expect(autoTrade.allow).not.toHaveBeenCalled()
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })

    it('the trade & risk warning for a widget\'s agents grants on "Allow auto-trading"', async () => {
      const wrapper = await mount()
      state.current.value = { kind: 'autoTrade', widgetId: 'w-2', widgetTitle: 'Agents Desk', maxOrdersPerRun: 2 }
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Allow auto-trading?')
      expect(body().querySelector('[data-testid="auto-trade-risk"]')?.textContent).toContain('at most 2 order')
      clickButton('Allow auto-trading')
      await flush()
      expect(autoTrade.allow).toHaveBeenCalledWith('w-2')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })
  })

  describe('joining a public widget live session (roomJoin)', () => {
    // Joining a room publishes the viewer's presence and board writes to the
    // host's audience — the dialog must say who that audience is.
    it('frames the ask and names exactly who will see you', async () => {
      const wrapper = await mount()
      state.current.value = {
        kind: 'roomJoin', widgetTitle: 'Momentum Radar', audience: 'friends', ownerName: null
      }
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Join live session?')
      expect(body().textContent).not.toContain('real funds')
      expect(fields()).toEqual({
        Widget: 'Momentum Radar',
        'Shared with': "The host's friends"
      })
    })

    it('confirms through a button labelled after the action: Join', async () => {
      const wrapper = await mount()
      state.current.value = {
        kind: 'roomJoin', widgetTitle: 'Momentum Radar', audience: 'friends', ownerName: null
      }
      await wrapper.vm.$nextTick()

      clickButton('Join')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })
  })

  describe('joining an app widget (appJoin)', () => {
    // Joining an app registers the viewer as a MEMBER of someone else's backend:
    // the operator sees them and may store what they do. The copy must say that,
    // and name who runs it.
    it('frames membership and names who runs the backend', async () => {
      const wrapper = await mount()
      state.current.value = {
        kind: 'appJoin', widgetTitle: 'Order Book', appName: 'orderbook', ownerName: 'alice'
      }
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Join this app?')
      expect(body().textContent).toContain('member')
      expect(body().textContent).not.toContain('real funds')
      expect(fields()).toEqual({
        Widget: 'Order Book',
        App: 'orderbook',
        'Run by': 'alice'
      })
    })

    it('confirms only through the Join app button', async () => {
      const wrapper = await mount()
      state.current.value = { kind: 'appJoin', widgetTitle: 'Order Book', appName: null, ownerName: null }
      await wrapper.vm.$nextTick()

      // Only the widget row when there is no distinct app name or operator.
      expect(fields()).toEqual({ Widget: 'Order Book' })
      clickButton('Join app')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })
  })

  describe('revealing the wallet address (walletAddress)', () => {
    // The address is public-key material, not funds — the copy must say so, or
    // the user is consenting to something scarier (or tamer) than reality.
    it('asks before sharing and pins the "public address" framing', async () => {
      const wrapper = await mount()
      state.current.value = { kind: 'walletAddress', widgetTitle: 'Tip Jar' }
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Share wallet address?')
      expect(body().textContent).toContain('public address')
      expect(fields()).toEqual({ Widget: 'Tip Jar' })

      clickButton('Share address')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })
  })

  describe('a change on a connected account (connectorWrite)', () => {
    it('shows the venue, the widget, the request and its whole content, uncut', async () => {
      const wrapper = await mount()
      const content = JSON.stringify({ title: 'x', body: 'y'.repeat(9000) }, null, 2)
      state.current.value = { kind: 'connectorWrite', venue: 'GitHub', widgetTitle: 'Triage', action: 'POST /repos/o/r/issues', content }
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Change something on GitHub?')
      expect(Object.values(fields())).toEqual(['Triage', 'POST /repos/o/r/issues'])
      expect(body().querySelector('[data-testid="connector-write-content"]')!.textContent).toBe(content)
      // Every change asks: there is no "don't ask again" here.
      expect(body().querySelector('[data-testid="auto-trade-remember"]')).toBeNull()
      clickButton('Allow this change')
      await vi.waitFor(() => expect(state.resolveCurrent).toHaveBeenCalledWith(true))
    })
  })

  describe('approving an on-chain transfer (walletTransfer)', () => {
    const transfer = (): OrderRequest => ({
      kind: 'walletTransfer',
      widgetTitle: 'Tip Jar',
      to: 'Fh3kSoLbAsE58AddR',
      amountUsdc: 1.5,
      reason: 'Monthly supporter tip'
    })

    // The recipient, the amount, and the fact that this is real money are the
    // entire basis for consent; the widget's reason is shown as ITS claim.
    it('spells out the transfer: real money, recipient, amount, claimed reason', async () => {
      const wrapper = await mount()
      state.current.value = transfer()
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Approve transaction')
      expect(body().textContent).toContain('real money')
      const f = fields()
      expect(f.To).toBe('Fh3kSoLbAsE58AddR')
      expect(f.Amount).toBe('1.5 USDC')
      expect(f.Says).toBe('Monthly supporter tip')
    })

    it('approves only through the Approve transfer button', async () => {
      const wrapper = await mount()
      state.current.value = transfer()
      await wrapper.vm.$nextTick()

      clickButton('Approve transfer')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
    })

    it('declines a transfer on Cancel', async () => {
      const wrapper = await mount()
      state.current.value = transfer()
      await wrapper.vm.$nextTick()

      clickButton('Cancel')
      expect(state.resolveCurrent).toHaveBeenCalledWith(false)
    })
  })

  describe('a Copilot app action (copilotAction)', () => {
    const action = (over: Partial<OrderRequest> = {}): OrderRequest => ({
      kind: 'copilotAction',
      title: 'Send a message to Alice (@alice)?',
      detail: 'see you at 5\nbring the charts',
      ...over
    })

    // The title IS the action; the detail is the exact content that will go out,
    // shown verbatim (line breaks kept) so the user reads what they approve.
    it('shows the action as its title and the exact content as the detail', async () => {
      const wrapper = await mount()
      state.current.value = action()
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('Send a message to Alice (@alice)?')
      const detail = body().querySelector('[data-testid="confirm-action-detail"]')
      expect(detail?.textContent).toBe('see you at 5\nbring the charts')
      expect(detail?.className).toContain('whitespace-pre-wrap')
      expect(body().textContent).not.toContain('real funds')
      expect(fields()).toEqual({})
    })

    it('confirms through a generic Confirm button and declines on Cancel', async () => {
      const wrapper = await mount()
      state.current.value = action()
      await wrapper.vm.$nextTick()

      clickButton('Confirm')
      expect(state.resolveCurrent).toHaveBeenCalledWith(true)
      clickButton('Cancel')
      expect(state.resolveCurrent).toHaveBeenCalledWith(false)
    })

    it('turns the confirm button red for a destructive action', async () => {
      const wrapper = await mount()
      state.current.value = action({ title: 'Close the screen "Crypto"?', danger: true })
      await wrapper.vm.$nextTick()

      const confirm = wrapper.findAllComponents({ name: 'UButton' }).find((b) => b.props('label') === 'Confirm')
      expect(confirm?.props('color')).toBe('error')
    })

    it('keeps the confirm button primary when not destructive', async () => {
      const wrapper = await mount()
      state.current.value = action()
      await wrapper.vm.$nextTick()

      const confirm = wrapper.findAllComponents({ name: 'UButton' }).find((b) => b.props('label') === 'Confirm')
      expect(confirm?.props('color')).toBe('primary')
    })
  })

  describe('the voice chip', () => {
    const chip = () => body().querySelector('[data-testid="confirm-voice-chip"]')

    it('says it is listening while voice can answer this request', async () => {
      const wrapper = await mount()
      state.voiceListening.value = true
      state.current.value = { kind: 'copilotAction', title: 'Post this?', origin: 'copilot', voiceConfirmable: true }
      await wrapper.vm.$nextTick()

      expect(chip()?.textContent).toContain('Listening for yes / no')
    })

    it('stays hidden while no voice session is listening', async () => {
      const wrapper = await mount()
      state.current.value = { kind: 'copilotAction', title: 'Post this?', voiceConfirmable: true }
      await wrapper.vm.$nextTick()

      expect(chip()).toBeNull()
    })

    // A widget's request is click-only: the chip must never suggest a spoken
    // "yes" could approve it.
    it('never shows on a request voice cannot answer', async () => {
      const wrapper = await mount()
      state.voiceListening.value = true
      state.current.value = { kind: 'walletAddress', widgetTitle: 'Tip Jar' }
      await wrapper.vm.$nextTick()

      expect(chip()).toBeNull()
    })
  })

  // Escape or a backdrop click would be a one-keystroke way past a live-money
  // gate, and a close button is a third exit that skips the decision.
  it('cannot be dismissed and offers no close button', async () => {
    const wrapper = await mount()
    state.current.value = order()
    await wrapper.vm.$nextTick()

    const modal = wrapper.findComponent({ name: 'UiModal' })
    expect(modal.props('dismissible')).toBe(false)
    expect(modal.props('close')).toBe(false)
  })

  // Sandboxed widgets also run on routes this component may not be on (a public
  // post page). Announcing itself is what lets useOrderConfirm decline requests
  // that nothing could render, instead of leaving the widget awaiting an answer
  // forever — and stop declining once a host is up.
  it('announces itself while mounted and stands down on unmount', async () => {
    const wrapper = await mount()
    expect(state.registerConfirmHost).toHaveBeenCalledTimes(1)
    expect(state.unregister).not.toHaveBeenCalled()

    wrapper.unmount()
    mounted.length = 0
    expect(state.unregister).toHaveBeenCalledTimes(1)
  })
})

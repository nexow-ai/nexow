<script setup lang="ts">
// Host-side consent modal for consequential actions requested by (untrusted,
// LLM-authored) widget code — broker orders, joining a public widget's live
// room, revealing the wallet address, approving an on-chain transfer. See
// useOrderConfirm / SCALABILITY_BACKLOG #6. Mounted ONCE at the app root; it
// renders in the host chrome (never inside a widget iframe), so a widget can
// neither fake nor bypass it. It is deliberately non-dismissible with no close
// button: the only exits are Cancel or the confirm button, and both resolve the
// pending promise, so a request can't be left hanging.
//
// It also confirms app actions the Copilot was asked to take (`copilotAction`:
// send a message, post, close a screen). Those — and the Copilot's own trades —
// may be answered out loud while a Kwami voice session is live; the chip below
// says so. Requests raised by widget code are never voice-confirmable.
import { computed, ref, watch, onBeforeUnmount, onMounted } from 'vue'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { allowAutoTrade } from '~/widgets/autoTrade'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { current, hasPending, resolveCurrent, registerConfirmHost, voiceListening, reviseCurrent, editCurrent } = useOrderConfirm()

// Announce that there IS somewhere to render a confirmation. Requests raised
// while no host is mounted are declined instead of queued (see useOrderConfirm),
// so a widget running on a route without this component can never hang.
let unregister: (() => void) | null = null
onMounted(() => { unregister = registerConfirmHost() })
onBeforeUnmount(() => { unregister?.(); unregister = null })

const editing = ref(false)
const draftText = ref('')
const draftRecipient = ref('')
/** "Don't ask again for this widget" — the auto-trade consent, given with this order. */
const remember = ref(false)
const saving = ref(false)
watch(() => current.value?.id, () => {
  editing.value = false
  remember.value = false
  const req = current.value
  draftText.value = req?.kind === 'copilotAction' ? req.editable?.text ?? '' : ''
  draftRecipient.value = req?.kind === 'copilotAction' ? req.editable?.recipient ?? '' : ''
})
function beginEdit() {
  const req = current.value
  if (req?.kind !== 'copilotAction' || !req.editable) return
  draftText.value = req.editable.text
  draftRecipient.value = req.editable.recipient
  editCurrent()
  editing.value = true
  voiceListening.value = false
}
const editable = computed(() => current.value?.kind === 'copilotAction' && !!current.value.editable)
const kind = computed(() => current.value?.kind ?? 'order')
const isClose = computed(() => kind.value === 'closePosition')
const isBroker = computed(() => kind.value === 'order' || kind.value === 'closePosition')
const isAction = computed(() => kind.value === 'copilotAction')
const isAutoTrade = computed(() => kind.value === 'autoTrade')
/** The widget a broker / auto-trade request is about, when it said. */
const tradeWidget = computed(() => {
  const r = current.value
  if (r?.kind === 'autoTrade') return { id: r.widgetId, title: r.widgetTitle }
  // isBroker, not r.kind: a request with no kind is a broker order (the legacy fallback).
  const b = r && isBroker.value ? (r as Extract<typeof r, { kind: 'order' | 'closePosition' }>) : null
  if (b?.widgetId) return { id: b.widgetId, title: b.widgetTitle || t('widget.autoTrade.untitled') }
  return null
})
/** Only a widget's own order may grant it auto-trading — never one the Copilot raised. */
const canRemember = computed(() => isBroker.value && !!tradeWidget.value && current.value?.origin !== 'copilot')
const maxOrders = computed(() => {
  const r = current.value
  return r?.kind === 'autoTrade' ? r.maxOrdersPerRun ?? null : null
})
/** Everything the widget would send, uncut: what is not shown cannot be approved. */
const writeContent = computed(() => {
  const r = current.value
  return r?.kind === 'connectorWrite' ? r.content ?? '' : ''
})
const actionDetail = computed(() => {
  const r = current.value
  return r?.kind === 'copilotAction' ? r.detail ?? '' : ''
})
/** A spoken yes/no can answer what is on screen right now. */
const showListening = computed(() => voiceListening.value && current.value?.voiceConfirmable === true)

const title = computed(() => {
  const r = current.value
  if (r?.kind === 'copilotAction') return r.title
  switch (kind.value) {
    case 'closePosition': return 'Confirm close position'
    case 'autoTrade': return t('widget.autoTrade.title')
    case 'roomJoin': return 'Join live session?'
    case 'appJoin': return 'Join this app?'
    case 'walletAddress': return 'Share wallet address?'
    case 'walletTransfer': return 'Approve transaction'
    case 'connectorWrite': return t('widget.connectorWrite.title', { venue: current.value?.kind === 'connectorWrite' ? current.value.venue : '' })
    default: return 'Confirm order'
  }
})

const confirmLabel = computed(() => {
  switch (kind.value) {
    case 'closePosition': return 'Close position'
    case 'autoTrade': return t('widget.autoTrade.allow')
    case 'roomJoin': return 'Join'
    case 'appJoin': return 'Join app'
    case 'walletAddress': return 'Share address'
    case 'walletTransfer': return 'Approve transfer'
    case 'connectorWrite': return t('widget.connectorWrite.allow')
    case 'copilotAction': return t('common.actionConfirm.confirm')
    default: return 'Place order'
  }
})

const confirmColor = computed(() => {
  const r = current.value
  if (r?.kind === 'copilotAction' || r?.kind === 'connectorWrite') return r.danger ? 'error' as const : 'primary' as const
  switch (kind.value) {
    case 'closePosition': return 'warning' as const
    case 'autoTrade': return 'warning' as const
    case 'walletTransfer': return 'warning' as const
    default: return 'primary' as const
  }
})

function audienceLabel(audience: string | null): string {
  switch (audience) {
    case 'everyone': return 'Everyone on Nexow'
    case 'followers': return "The host's followers"
    case 'friends': return "The host's friends"
    case 'friend_tag': return 'A group the host chose'
    default: return 'Everyone on Nexow'
  }
}

const rows = computed(() => {
  const r = current.value
  if (!r) return [] as { label: string; value: string }[]
  const out: { label: string; value: string }[] = []
  if (r.kind === 'copilotAction') {
    // Title and detail say it all — a label/value table would only repeat them.
  } else if (r.kind === 'autoTrade') {
    out.push({ label: 'Widget', value: r.widgetTitle })
  } else if (r.kind === 'roomJoin') {
    out.push({ label: 'Widget', value: r.widgetTitle })
    out.push({ label: 'Shared with', value: audienceLabel(r.audience) })
    if (r.ownerName) out.push({ label: 'Host', value: r.ownerName })
  } else if (r.kind === 'appJoin') {
    out.push({ label: 'Widget', value: r.widgetTitle })
    if (r.appName && r.appName !== r.widgetTitle) out.push({ label: 'App', value: r.appName })
    if (r.ownerName) out.push({ label: 'Run by', value: r.ownerName })
  } else if (r.kind === 'walletAddress') {
    out.push({ label: 'Widget', value: r.widgetTitle })
  } else if (r.kind === 'walletTransfer') {
    out.push({ label: 'Widget', value: r.widgetTitle })
    out.push({ label: 'To', value: r.to })
    out.push({ label: 'Amount', value: `${r.amountUsdc} USDC` })
    if (r.reason) out.push({ label: 'Says', value: r.reason })
  } else if (r.kind === 'connectorWrite') {
    out.push({ label: t('widget.connectorWrite.widget'), value: r.widgetTitle || t('widget.autoTrade.untitled') })
    out.push({ label: t('widget.connectorWrite.change'), value: r.action })
  } else {
    // Broker order/close — also the fallback when kind is absent (legacy
    // callers), which the component test exercises deliberately.
    const b = r as Extract<typeof r, { venue: string }>
    if (b.widgetId) out.push({ label: 'Widget', value: tradeWidget.value?.title ?? '' })
    out.push({ label: 'Venue', value: b.venue })
    if (b.account) out.push({ label: 'Account', value: b.account })
    out.push({ label: 'Symbol', value: b.symbol })
    if (b.side) out.push({ label: 'Side', value: b.side })
    if (b.units != null) out.push({ label: 'Units', value: String(b.units) })
    if (b.type) out.push({ label: 'Type', value: b.type })
    if (b.price != null) out.push({ label: 'Price', value: String(b.price) })
  }
  return out
})

/** The confirm button. Granting auto-trading is written BEFORE the answer goes back, so
 *  the widget's next order (and its cloud agents) already see it. An auto-trade request
 *  whose consent could not be saved answers no; an order still goes through — the user
 *  did confirm it — and only the "don't ask again" is lost, which they are told. */
async function confirm() {
  // A second click while the consent saves would otherwise answer the NEXT request.
  if (saving.value) return
  const widget = tradeWidget.value
  const grant = widget && (isAutoTrade.value || (canRemember.value && remember.value))
  if (grant) {
    saving.value = true
    try {
      await allowAutoTrade(widget.id)
    } catch (err) {
      console.warn('[nexow] could not save the auto-trade consent', err)
      notify({ level: 'error', source: 'trading', title: t('widget.autoTrade.saveFailed'), record: false, force: true })
      if (isAutoTrade.value) {
        saving.value = false
        resolveCurrent(false)
        return
      }
    }
    saving.value = false
  }
  resolveCurrent(true)
}

// Defensive: any close path that isn't the confirm button counts as a decline, so the
// pending promise always resolves (dismissible/close are off, so this rarely fires).
function onOpenChange(open: boolean) {
  if (!open) resolveCurrent(false)
}
</script>

<template>
  <UiModal
    :open="hasPending"
    :dismissible="false"
    :close="false"
    :title="title"
    @update:open="onOpenChange"
  >
    <template #body>
      <p
        v-if="showListening"
        class="mb-3 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
        data-testid="confirm-voice-chip"
      >
        <UIcon name="i-lucide-mic" class="size-3.5" />
        {{ t('common.actionConfirm.listening') }}
      </p>
      <p v-if="isAction" class="mb-3 text-sm text-muted">
        {{ t('common.actionConfirm.intro') }}
      </p>
      <div v-if="editing" class="mb-3 space-y-3">
        <label class="block text-sm">{{ t('copilot.draftRecipient') }}
          <input v-model="draftRecipient" maxlength="80" class="mt-1 w-full rounded border border-default bg-default p-2" />
        </label>
        <label class="block text-sm">{{ t('copilot.draftMessage') }}
          <textarea v-model="draftText" maxlength="4000" rows="5" class="mt-1 w-full rounded border border-default bg-default p-2" />
        </label>
      </div>
      <p
        v-if="!editing && isAction && actionDetail"
        class="rounded-md bg-elevated px-3 py-2 text-sm font-medium whitespace-pre-wrap break-words text-highlighted"
        data-testid="confirm-action-detail"
      >{{ actionDetail }}</p>
      <p v-else-if="isBroker" class="mb-3 text-sm text-muted">
        <span v-if="tradeWidget" class="font-medium text-highlighted">{{ tradeWidget.title }}</span>
        <template v-else>A widget</template> is requesting to
        {{ isClose ? 'close a position' : 'place a live order' }} on your connected account. This runs
        with <span class="font-medium text-highlighted">real funds</span> — confirm only if you
        initiated it.
      </p>
      <p v-else-if="kind === 'roomJoin'" class="mb-3 text-sm text-muted">
        This public widget wants you to join its live session. Anything it saves to the shared
        board — and your <span class="font-medium text-highlighted">name and avatar</span> in the
        participant list — becomes visible to the audience below. You can leave at any time by
        closing the widget.
      </p>
      <p v-else-if="kind === 'appJoin'" class="mb-3 text-sm text-muted">
        This widget runs a backend app and wants to register you as a
        <span class="font-medium text-highlighted">member</span>. The app's operator can see your
        name and avatar in its member list, and its backend may keep what you do in it under your
        account. You can leave at any time from the widget's Backend tab.
      </p>
      <p v-else-if="kind === 'walletAddress'" class="mb-3 text-sm text-muted">
        This widget wants to read your connected wallet's
        <span class="font-medium text-highlighted">public address</span>. It cannot sign or move
        funds with it, but sharing it reveals your on-chain activity to the widget — and to anyone
        the widget shares its data with.
      </p>
      <p v-else-if="kind === 'walletTransfer'" class="mb-3 text-sm text-muted">
        This widget proposes sending <span class="font-medium text-highlighted">real money</span>
        from your wallet. Nexow does not hold or refund these funds, and the widget's stated reason
        is its own claim, not a verified fact. Approve only if you understand and initiated this
        payment — your wallet will ask you to sign it next.
      </p>
      <p v-else-if="kind === 'connectorWrite'" class="mb-3 text-sm text-muted">
        {{ t('widget.connectorWrite.intro') }}
      </p>
      <p v-else-if="isAutoTrade" class="mb-3 text-sm text-muted" data-testid="auto-trade-risk">
        {{ t('widget.autoTrade.risk', { widget: tradeWidget?.title ?? '' }) }}
        <template v-if="maxOrders">{{ t('widget.autoTrade.cap', { n: maxOrders }) }}</template>
      </p>
      <dl v-if="current" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <template v-for="row in rows" :key="row.label">
          <dt class="text-muted">{{ row.label }}</dt>
          <dd class="font-medium break-all text-highlighted">{{ row.value }}</dd>
        </template>
      </dl>
      <pre
        v-if="writeContent"
        class="mt-3 max-h-64 overflow-auto rounded-md bg-elevated px-3 py-2 text-xs whitespace-pre-wrap break-words text-highlighted"
        tabindex="0"
        data-testid="connector-write-content"
      >{{ writeContent }}</pre>
      <div v-if="canRemember" class="mt-4 space-y-2">
        <UCheckbox v-model="remember" :label="t('widget.autoTrade.remember')" data-testid="auto-trade-remember" />
        <p v-if="remember" class="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning" data-testid="auto-trade-risk">
          {{ t('widget.autoTrade.risk', { widget: tradeWidget?.title ?? '' }) }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton :label="t('common.cancel')" color="neutral" variant="soft" @click="resolveCurrent(false)" />
        <UButton v-if="editable && !editing" :label="t('copilot.editDraft')" variant="soft" @click="beginEdit" />
        <UButton v-if="editing" :label="t('copilot.reviewDraft')" :disabled="!draftText.trim() || !draftRecipient.trim()" @click="reviseCurrent({text: draftText, recipient: draftRecipient})" />
        <UButton v-else
          :label="confirmLabel"
          :color="confirmColor"
          icon="i-lucide-shield-check"
          :ui="{ leadingIcon: 'size-4' }"
          :loading="saving"
          @click="confirm"
        />
      </div>
    </template>
  </UiModal>
</template>

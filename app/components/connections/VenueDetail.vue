<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import {
  ASSET_CLASS_BY_ID,
  ASSET_CLASS_ICONS,
  CAPABILITY_ICONS,
  CATALOG_FACET_COLORS,
  assetClassDescriptionKey,
  capabilityDescriptionKey,
  capabilityLabelKey,
  INSTRUMENT_TYPE_BY_ID,
  INSTRUMENT_TYPE_ICONS,
  instrumentTypeDescriptionKey,
  VENUE_TYPE_ICONS,
  venueTypeDescriptionKey,
  venueTypeLabelKey,
  CLAUDE_KEY_VENUE_ID,
  type CatalogVenue
} from '~/connections/connectionCatalog'
import type { ConnectionEnv, ConnectionScope } from '~/connections/connectionTypes'
import { PROVIDERS } from '~/connections'
import { loadDoc } from '~/connections/connectionDocs'
import {
  WalletNotDetectedError,
  WalletPageReloadError,
  consumeWalletPairRetry,
  watchWalletAccount
} from '~/connections/providers/lib/injectedWallets'
import { shortAddress } from '~/connections/providers/lib/wallet'
import { isAddConnectionError, useConnections } from '~/composables/connections/useConnections'
import { useConnectionDirect } from '~/composables/connections/useConnectionDirect'
import { connectGoogle, disconnectGoogle } from '~/connections/providers/lib/googleConnect'
import { unlinkWhatsapp } from '~/connections/providers/lib/whatsappLink'
import { GOOGLE_OAUTH_MARKER } from '~/connections/providers/google-calendar'
import { WHATSAPP_LINK_MARKER } from '~/connections/providers/whatsapp'

// Parent re-keys this component per venue, so a fresh mount initialises the form
// from the selected venue — no per-venue reset logic needed here.
const props = defineProps<{ venue: CatalogVenue }>()
defineEmits<{ back: [] }>()

const { t } = useI18n({ useScope: 'global' })
const { connectionsForVenue, addConnection, removeConnection, updateConnection } = useConnections()
const { directStatus, directBlockedReason, isDirect, setDirect } = useConnectionDirect()

// "Connect directly from the browser". CORS-friendly venues get a working toggle;
// venues that can't go direct surface a DISABLED toggle with an explanation rather
// than hiding the option — 'blocked' in a caution tone (proxy-only by design, e.g.
// Coinbase), 'local' in a reassuring tone (already on-machine, e.g. Interactive
// Brokers); everything else shows nothing.
const direct = computed(() => directStatus(props.venue.id))
// Both locked-off states disable the switch; only the tone (and reason) differ.
const directLocked = computed(() => direct.value === 'blocked' || direct.value === 'local')
const directBlockedKey = computed(() => directBlockedReason(props.venue.id))
const directConnect = computed({
  get: () => isDirect(props.venue.id),
  set: (on: boolean) => setDirect(props.venue.id, on)
})

const provider = PROVIDERS[props.venue.id]
const requiresKey = !!provider?.requiresKey
const fields = props.venue.auth?.fields ?? []
// A venue that collects an API key shows the connect/manage UI — even when data
// is keyless (Binance serves public charts without a key but needs one to trade).
const needsApiKey = fields.some((f) => f.key === 'apiKey')
// A venue that collects ANY field shows the form: keyless social venues (Reddit,
// Bluesky, Mastodon, StockTwits) have no apiKey but take optional defaults (a
// subreddit, a handle, an instance) that only a stored connection can carry.
// Fast Connectors (one-click OAuth) have no fields but still need the connect UI.
const fastAuth = provider?.fastAuth
const showConnectForm = fields.length > 0 || !!fastAuth
const environments = props.venue.auth?.environments ?? []
const scopes = provider?.scopes ?? (['both'] as ConnectionScope[])
const showConnectionLabel = computed(() => props.venue.kind !== 'service')

const credentials = reactive<Record<string, string>>({})
for (const f of fields) credentials[f.key] = f.value ?? ''
const environment = ref<string>(environments[0]?.value ?? '')
const label = ref('')
const scope = ref<ConnectionScope>(scopes[0] ?? 'both')
const busy = ref(false)
const error = ref('')

const venueConnections = computed(() => connectionsForVenue(props.venue.id))

const docText = ref<string | null>(null)
onMounted(async () => {
  const path = props.venue.docs?.[0]
  if (path) docText.value = await loadDoc(path)
})

const envItems = computed(() => environments.map((e) => ({ label: e.label, value: e.value as string })))
const scopeItems = computed(() =>
  scopes.map((s) => ({
    label:
      s === 'data' ? t('connections.detail.scopeData')
      : s === 'trading' ? t('connections.detail.scopeTrading')
      : t('connections.detail.scopeBoth'),
    value: s
  }))
)

/** Pick which account a connection uses by default (only meaningful when >1). */
function setDefaultAccount(connectionId: string, accountId: string) {
  void updateConnection(connectionId, { defaultAccountId: accountId })
}

function connectionErrorMessage(e: unknown): string {
  if (isAddConnectionError(e)) return t(`connections.detail.errors.${e.code}`, e.params)
  return e instanceof Error ? e.message : String(e)
}

// Wallet venues pair with the INSTALLED wallet (extension popup / wallet app's
// in-app browser): the wallet itself approves sharing the address, then the
// normal add-connection flow runs with it. The manual field below stays as the
// watch-any-address fallback.
const canPairWallet = !!provider?.pairWallet
const toast = useToast()

async function onPairWallet() {
  if (!provider?.pairWallet) return
  busy.value = true
  error.value = ''
  try {
    const pairing = await provider.pairWallet()
    credentials.apiKey = pairing.address
    for (const [k, v] of Object.entries(pairing.meta ?? {})) credentials[k] = v
  } catch (e) {
    // Missing wallet → an install tab just opened in the background; say so,
    // or the click reads as "nothing happened".
    if (e instanceof WalletNotDetectedError) {
      toast.add({
        title: t('connections.detail.walletToastNotDetected', { name: props.venue.name }),
        description: t('connections.detail.walletToastNotDetectedBody'),
        icon: 'i-lucide-download',
        color: 'warning'
      })
      busy.value = false
      return
    }
    // Page is about to reload to pick the extension up — stay quiet (a toast
    // wouldn't survive the reload; the auto-retry announces itself instead).
    if (e instanceof WalletPageReloadError) {
      busy.value = false
      return
    }
    error.value = e instanceof Error ? e.message : String(e)
    busy.value = false
    return
  }
  busy.value = false
  walletSwitched.value = null
  await onAdd()
}

// Pairing snapshots ONE address — if the user then switches accounts inside the
// wallet, the stored connection no longer follows. Watch the active account
// (passively, no popup) and offer to track the new address when it isn't
// covered by an existing connection.
const walletSwitched = ref<string | null>(null)
let stopWalletWatch: (() => void) | null = null

function addressTracked(address: string): boolean {
  const a = address.toLowerCase()
  return venueConnections.value.some((c) => (c.credentials.apiKey || '').toLowerCase() === a)
}

// After a post-install reload, the wallet is injected — resume Connect
// automatically (the retry flag is keyed by wallet/venue id). The toast is what
// explains the reload the user just watched happen.
onMounted(() => {
  if (!canPairWallet) return
  if (consumeWalletPairRetry(props.venue.id)) {
    toast.add({
      title: t('connections.detail.walletToastRetrying', { name: props.venue.name }),
      icon: 'i-lucide-refresh-cw',
      color: 'neutral'
    })
    void onPairWallet()
  }
  void watchWalletAccount(props.venue.id, (address) => {
    walletSwitched.value = address && !addressTracked(address) ? address : null
  }).then((stop) => {
    stopWalletWatch = stop
  })
})

onUnmounted(() => stopWalletWatch?.())

// OAuth venues (e.g. Strava) mint their long-lived token through a consent
// POPUP instead of asking the user to paste one: the provider opens the venue's
// approval page, our /oauth/<venue> landing page hands the one-time code back,
// the venue proxy exchanges it, and the resolved fields (e.g. refreshToken)
// fill the form — then the normal add-connection flow runs, like pairWallet.
const canOAuth = !!provider?.authorizeOAuth
const oauthDomain = computed(() => (import.meta.client ? window.location.hostname : ''))

async function onOAuthAuthorize() {
  if (!provider?.authorizeOAuth) return
  busy.value = true
  error.value = ''
  try {
    const minted = await provider.authorizeOAuth({ credentials: { ...credentials } })
    for (const [k, v] of Object.entries(minted)) credentials[k] = v
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    busy.value = false
    return
  }
  busy.value = false
  await onAdd()
  if (!error.value) {
    toast.add({
      title: t('connections.detail.oauthToastConnected', { name: props.venue.name }),
      icon: 'i-lucide-check',
      color: 'primary'
    })
  }
}

// Fast Connectors (Google sign-in, WhatsApp QR): the SERVER holds the credential, so the saved
// connection carries only a non-secret marker. Reconnecting (consent redone, QR scanned again)
// finds the connection already saved — the credential lives server-side, so that is success.
async function finishFast(marker: string, quiet = false) {
  const existing = connectionsForVenue(props.venue.id)
  // Opening the panel while already linked and connected is not news.
  if (quiet && existing.length > 0) return
  if (existing.length === 0) {
    credentials.apiKey = marker
    await onAdd()
    if (error.value) return
  }
  toast.add({
    title: t('connections.detail.oauthToastConnected', { name: props.venue.name }),
    icon: 'i-lucide-check',
    color: 'primary'
  })
}

// Removing a Fast connection also drops the SERVER-side credential: WhatsApp is unlinked; the
// Google grant is revoked only when no other Google service (Gmail / Calendar) still uses it.
async function onRemove(id: string) {
  await removeConnection(id)
  try {
    if (fastAuth?.kind === 'qr') await unlinkWhatsapp()
    else if (fastAuth?.kind === 'google') {
      const others = ['gmail', 'google_calendar'].filter((v) => v !== props.venue.id)
      if (!others.some((v) => connectionsForVenue(v).length > 0)) await disconnectGoogle()
    }
  } catch {
    toast.add({ title: t('connections.detail.fastRemoveFailed'), color: 'warning', icon: 'i-lucide-triangle-alert' })
  }
}

async function onFastGoogle() {
  if (fastAuth?.kind !== 'google') return
  busy.value = true
  error.value = ''
  try {
    await connectGoogle(fastAuth.service)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    busy.value = false
    return
  }
  busy.value = false
  await finishFast(GOOGLE_OAUTH_MARKER)
}

async function onWhatsappLinked(_phone: string, fresh: boolean) {
  error.value = ''
  await finishFast(WHATSAPP_LINK_MARKER, !fresh)
}

async function onAdd() {
  if (needsApiKey && !(credentials.apiKey ?? '').trim()) {
    error.value = t('connections.apiKeyRequired')
    return
  }
  busy.value = true
  error.value = ''
  // Captured before the post-save reset — the success toast names the address.
  const walletAddress = props.venue.kind === 'wallet' ? (credentials.apiKey ?? '').trim() : ''
  try {
    await addConnection(props.venue.id, {
      credentials: { ...credentials },
      environment: (environment.value || null) as ConnectionEnv,
      scope: scope.value,
      label: label.value
    })
    for (const f of fields) credentials[f.key] = f.value ?? ''
    label.value = ''
    // Wallet connects (paired or pasted) confirm with a toast: the new row lands
    // mid-panel and pairing's wallet popup steals focus, so success needs a
    // signal of its own.
    if (walletAddress) {
      toast.add({
        title: t('connections.detail.walletToastConnected'),
        description: `${props.venue.name} · ${shortAddress(walletAddress)}`,
        icon: 'i-lucide-wallet',
        color: 'primary'
      })
    }
  } catch (e) {
    error.value = connectionErrorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Cover banner (wide brand mark) -->
    <div v-if="venue.bannerLogoUrl" class="-mx-2 -mt-2 overflow-hidden">
      <div class="relative h-28">
        <img
          :src="venue.bannerLogoUrl"
          :alt="venue.name"
          class="size-full object-cover object-center"
        />
        <UButton
          icon="i-lucide-chevron-left"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          class="absolute left-1.5 top-1.5 bg-default/80 backdrop-blur-sm"
          :aria-label="$t('connections.detail.close')"
          @click="$emit('back')"
        />
      </div>
    </div>

    <!-- Identity -->
    <UButton
      v-if="!venue.bannerLogoUrl"
      icon="i-lucide-chevron-left"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      class="self-start"
      :aria-label="$t('connections.detail.close')"
      @click="$emit('back')"
    />

    <div class="flex flex-col gap-1.5">
      <div class="flex items-start gap-2.5">
        <div
          class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md"
          :class="venue.logoUrl
            ? venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
            : 'bg-elevated'"
        >
          <img
            v-if="venue.logoUrl"
            :src="venue.logoUrl"
            :alt="venue.name"
            class="size-full object-center"
            :class="venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-1'"
          />
          <span v-else class="text-sm font-semibold text-muted">{{ venue.name.charAt(0) }}</span>
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 items-center gap-1">
            <span class="truncate text-sm font-semibold text-highlighted">{{ venue.name }}</span>
            <a
              v-if="venue.links?.website"
              :href="venue.links.website.url"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex shrink-0 rounded p-0.5 text-dimmed transition hover:bg-elevated hover:text-highlighted"
              :aria-label="venue.links.website.label || $t('connections.detail.visitWebsite', { name: venue.name })"
            >
              <UIcon name="i-lucide-external-link" class="size-3 mb-0.5" />
            </a>
          </div>
          <p v-if="venue.notes" class="mt-0.5 text-[11px] leading-snug text-dimmed">
            {{ venue.notes }}
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1">
        <span
          v-if="venue.fast"
          class="inline-flex items-center gap-0.5 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary"
          :title="$t('connections.catalog.fastHint')"
        ><UIcon name="i-lucide-zap" class="size-2.5" />{{ $t('connections.catalog.fast') }}</span>
        <ConnectionsCatalogFacetHint
          :label="$t(venueTypeLabelKey(venue.venue_type))"
          :description="$t(venueTypeDescriptionKey(venue.venue_type))"
          :icon="VENUE_TYPE_ICONS[venue.venue_type]"
        >
          <span
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
            :class="CATALOG_FACET_COLORS.venue_type.chip"
          >
            <UIcon
              v-if="VENUE_TYPE_ICONS[venue.venue_type]"
              :name="VENUE_TYPE_ICONS[venue.venue_type]"
              class="size-3 shrink-0"
            />
            {{ $t(venueTypeLabelKey(venue.venue_type)) }}
          </span>
        </ConnectionsCatalogFacetHint>
        <ConnectionsCatalogFacetHint
          v-for="cap in venue.capabilities"
          :key="cap"
          :label="$t(capabilityLabelKey(cap))"
          :description="$t(capabilityDescriptionKey(cap))"
          :icon="CAPABILITY_ICONS[cap]"
        >
          <span
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
            :class="CATALOG_FACET_COLORS.capability.chip"
          >
            <UIcon v-if="CAPABILITY_ICONS[cap]" :name="CAPABILITY_ICONS[cap]" class="size-3 shrink-0" />
            {{ $t(capabilityLabelKey(cap)) }}
          </span>
        </ConnectionsCatalogFacetHint>
      </div>

      <div v-if="venue.asset_classes.length" class="flex flex-wrap items-center gap-1">
        <ConnectionsCatalogFacetHint
          v-for="ac in venue.asset_classes"
          :key="`ac-${ac}`"
          :label="ASSET_CLASS_BY_ID[ac]?.name ?? ac.replace('_', ' ')"
          :description="$t(assetClassDescriptionKey(ac))"
          :icon="ASSET_CLASS_ICONS[ac]"
        >
          <span
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] capitalize"
            :class="CATALOG_FACET_COLORS.asset_class.chip"
          >
            <UIcon
              v-if="ASSET_CLASS_ICONS[ac]"
              :name="ASSET_CLASS_ICONS[ac]"
              class="size-3 shrink-0"
            />
            {{ ASSET_CLASS_BY_ID[ac]?.name ?? ac.replace('_', ' ') }}
          </span>
        </ConnectionsCatalogFacetHint>
      </div>

      <div v-if="venue.instrument_types.length" class="flex flex-wrap items-center gap-1">
        <ConnectionsCatalogFacetHint
          v-for="it in venue.instrument_types"
          :key="`it-${it}`"
          :label="INSTRUMENT_TYPE_BY_ID[it]?.label ?? it.replace('_', ' ')"
          :description="$t(instrumentTypeDescriptionKey(it))"
          :icon="INSTRUMENT_TYPE_ICONS[it]"
        >
          <span
            class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] capitalize"
            :class="CATALOG_FACET_COLORS.instrument_type.chip"
          >
            <UIcon
              v-if="INSTRUMENT_TYPE_ICONS[it]"
              :name="INSTRUMENT_TYPE_ICONS[it]"
              class="size-3 shrink-0"
            />
            {{ INSTRUMENT_TYPE_BY_ID[it]?.label ?? it.replace('_', ' ') }}
          </span>
        </ConnectionsCatalogFacetHint>
      </div>
    </div>

    <!-- Connect / status -->
    <template v-if="!venue.available">
      <div class="flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1.5 text-xs text-muted">
        <UIcon name="i-lucide-clock" class="size-3.5" />
        {{ $t('connections.detail.comingSoon') }}
      </div>
    </template>

    <!-- Claude's key is the BYOK codegen key (useApiKey), not a stored Connection —
         its own mode / model / key controls stand in for the add-connection form. -->
    <ConnectionsClaudeKeySettings v-else-if="venue.id === CLAUDE_KEY_VENUE_ID" />

    <template v-else>
      <!-- Keyless venues still serve public market data without any connection. -->
      <div
        v-if="!requiresKey"
        class="flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-1.5 text-xs text-success"
      >
        <UIcon name="i-lucide-check" class="size-3.5 shrink-0" />
        {{ $t('connections.detail.publicNoKey') }}
      </div>

      <!-- Venues that collect credentials — or any optional defaults — show the
           connect/manage UI. For a keyless venue (Binance) this sits alongside the
           public-data note above: public charts need no key, trading does. -->
      <template v-if="showConnectForm">
      <!-- Existing accounts -->
      <div class="flex flex-col gap-1.5">
        <span class="px-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ $t('connections.detail.yourConnections') }}
        </span>
        <p v-if="!venueConnections.length" class="px-0.5 text-[11px] text-dimmed">
          {{ $t('connections.detail.noConnections') }}
        </p>
        <div
          v-for="(c, i) in venueConnections"
          :key="c.id"
          class="flex items-start gap-2 rounded-md border border-default px-2 py-1.5"
        >
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="truncate text-xs font-medium text-highlighted">{{ c.label }}</span>
              <span
                v-if="c.environment"
                class="rounded px-1 py-0.5 text-[9px] font-medium uppercase"
                :class="c.environment === 'live' ? 'bg-warning/15 text-warning' : 'bg-elevated text-muted'"
              >{{ c.environment }}</span>
              <span v-if="i === 0" class="rounded bg-primary/15 px-1 py-0.5 text-[9px] text-primary">
                {{ $t('connections.detail.default') }}
              </span>
              <!-- The record survived but its secrets didn't: say so HERE, where the
                   fix (re-enter the key) is, instead of letting every widget on this
                   venue fail with a message that blames the venue. -->
              <span
                v-if="c.credentialsUnavailable"
                class="flex items-center gap-1 rounded bg-error/15 px-1 py-0.5 text-[9px] font-medium text-error"
              >
                <UIcon name="i-lucide-key-round" class="size-2.5 shrink-0" />
                {{ t('connections.detail.keyUnreadable') }}
              </span>
            </div>
            <p v-if="c.credentialsUnavailable" class="mt-1 text-[10px] leading-snug text-error">
              {{ t('connections.detail.keyUnreadableHint') }}
            </p>
            <!-- Accounts this credential reaches. >1 -> click to set the default. -->
            <div v-if="c.accounts?.length" class="mt-1 flex flex-col gap-0.5">
              <UTooltip
                v-for="a in c.accounts"
                :key="a.id"
                :text="$t('connections.detail.setDefaultAccount')"
                :disabled="c.accounts.length <= 1"
              >
                <button
                  type="button"
                  class="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left"
                  :class="c.accounts.length > 1 ? 'hover:bg-elevated' : 'cursor-default'"
                  :disabled="c.accounts.length <= 1"
                  @click="setDefaultAccount(c.id, a.id)"
                >
                  <UIcon
                    :name="a.id === (c.defaultAccountId ?? c.accounts[0]?.id) ? 'i-lucide-check-circle-2' : 'i-lucide-circle'"
                    class="size-3 shrink-0"
                    :class="a.id === (c.defaultAccountId ?? c.accounts[0]?.id) ? 'text-primary' : 'text-dimmed'"
                  />
                  <span class="truncate text-[10px] text-muted">{{ a.label || a.id }}</span>
                  <span v-if="a.label && a.label !== a.id" class="truncate text-[9px] text-dimmed">{{ a.id }}</span>
                  <span v-if="a.currency" class="ml-auto shrink-0 text-[9px] text-dimmed">{{ a.currency }}</span>
                </button>
              </UTooltip>
            </div>
          </div>
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('connections.detail.remove')"
            @click="onRemove(c.id)"
          />
        </div>
      </div>

      <!-- Add connection form -->
      <div class="flex flex-col gap-1.5 rounded-lg border border-default p-2">
        <span class="text-[11px] font-medium text-muted">{{ $t('connections.detail.addConnection') }}</span>
        <template v-if="canPairWallet">
          <UButton
            icon="i-lucide-wallet"
            color="primary"
            size="xs"
            block
            :loading="busy"
            @click="onPairWallet"
          >
            {{ t('connections.detail.connectWallet', { name: venue.name }) }}
          </UButton>
          <p class="text-[10px] leading-4 text-dimmed">
            {{ t('connections.detail.connectWalletHint') }}
          </p>
          <div
            v-if="walletSwitched"
            class="flex items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1"
          >
            <span class="text-[10px] leading-4 text-toned">
              {{ t('connections.detail.walletSwitched', { address: shortAddress(walletSwitched) }) }}
            </span>
            <UButton size="3xs" color="warning" variant="soft" :loading="busy" @click="onPairWallet">
              {{ t('connections.detail.walletSwitchedConnect') }}
            </UButton>
          </div>
          <div class="flex items-center gap-2">
            <div class="h-px flex-1 bg-default" />
            <span class="text-[10px] text-dimmed">{{ t('connections.detail.connectWalletOr') }}</span>
            <div class="h-px flex-1 bg-default" />
          </div>
        </template>
        <template v-for="f in fields" :key="f.key">
          <USelect
            v-if="f.type === 'select'"
            v-model="credentials[f.key]"
            :items="(f.options ?? []).map((o) => ({ label: o.label, value: o.value }))"
            size="xs"
            class="w-full"
          />
          <UInput
            v-else
            v-model="credentials[f.key]"
            :type="f.type === 'password' ? 'password' : 'text'"
            autocomplete="off"
            :placeholder="f.placeholder || f.label"
            size="xs"
            class="w-full"
          />
        </template>

        <template v-if="fastAuth?.kind === 'google'">
          <UButton
            icon="i-simple-icons-google"
            color="primary"
            size="xs"
            block
            :loading="busy"
            @click="onFastGoogle"
          >
            {{ t('connections.detail.fastGoogleConnect') }}
          </UButton>
          <p class="text-[10px] leading-4 text-dimmed">
            {{ t('connections.detail.fastGoogleHint', { name: venue.name }) }}
          </p>
        </template>

        <template v-if="fastAuth?.kind === 'qr'">
          <ConnectionsWhatsappLink @linked="onWhatsappLinked" />
          <p class="text-[10px] leading-4 text-dimmed">
            {{ t('connections.detail.whatsappHint') }}
          </p>
        </template>

        <template v-if="canOAuth">
          <UButton
            icon="i-lucide-shield-check"
            color="primary"
            size="xs"
            block
            :loading="busy"
            @click="onOAuthAuthorize"
          >
            {{ t('connections.detail.oauthAuthorize', { name: venue.name }) }}
          </UButton>
          <p class="text-[10px] leading-4 text-dimmed">
            {{ t('connections.detail.oauthHint', { name: venue.name, domain: oauthDomain }) }}
          </p>
        </template>

        <a
          v-if="venue.links?.apiKey"
          :href="venue.links.apiKey.url"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex w-fit items-center gap-1 text-[11px] text-primary hover:underline"
        >
          {{ venue.links.apiKey.label }}
          <UIcon name="i-lucide-external-link" class="size-3 shrink-0" />
        </a>

        <USelect
          v-if="envItems.length"
          v-model="environment"
          :items="envItems"
          size="xs"
          class="w-full"
        />
        <USelect
          v-if="scopeItems.length > 1"
          v-model="scope"
          :items="scopeItems"
          size="xs"
          class="w-full"
        />
        <UInput
          v-if="showConnectionLabel && !fastAuth"
          v-model="label"
          :placeholder="$t('connections.detail.labelPlaceholder')"
          size="xs"
          class="w-full"
        />

        <UButton
          v-if="!fastAuth"
          :label="$t('connections.detail.addConnection')"
          icon="i-lucide-plus"
          color="primary"
          variant="soft"
          size="xs"
          class="self-start"
          :loading="busy"
          @click="onAdd"
        />
        <p v-if="error" class="text-[11px] text-error">{{ error }}</p>
      </div>

      <!-- Browser-direct routing. CORS-friendly venues get a working toggle (off =
           calls go through the Nexow server; on = straight from this browser, next
           request, no reload). Venues that can't go direct show the same row but
           DISABLED, so the option reads as considered, not missing: 'blocked' in an
           amber caution tone (proxy-only by design), 'local' in a green reassuring
           tone (already on the user's machine, e.g. Interactive Brokers). -->
      <div
        v-if="direct !== 'none'"
        class="flex items-start gap-2 rounded-lg border p-2"
        :class="
          direct === 'local' ? 'border-success/40 bg-success/5'
          : direct === 'blocked' ? 'border-warning/40 bg-warning/5'
          : 'border-default'
        "
      >
        <div class="min-w-0 flex-1">
          <span class="flex items-center gap-1 text-[11px] font-medium text-muted">
            <UIcon v-if="direct === 'local'" name="i-lucide-shield-check" class="size-3 text-success" />
            <UIcon v-else-if="direct === 'blocked'" name="i-lucide-shield-alert" class="size-3 text-warning" />
            {{ $t(direct === 'local' ? 'connections.detail.directLocalTitle' : 'connections.detail.directTitle') }}
          </span>
          <p
            class="mt-0.5 text-[11px]"
            :class="direct === 'local' ? 'text-success' : direct === 'blocked' ? 'text-warning' : 'text-dimmed'"
          >
            {{ directLocked && directBlockedKey ? $t(directBlockedKey) : $t('connections.detail.directHint') }}
          </p>
        </div>
        <!-- A 'local' venue (e.g. Interactive Brokers) is already as private as it
             gets, so there's no toggle to offer — a disabled switch would only imply
             a withheld "more direct" mode. The reassuring status line stands alone.
             'blocked' venues keep the disabled switch so the option reads considered. -->
        <USwitch
          v-if="direct !== 'local'"
          :model-value="directLocked ? false : directConnect"
          :disabled="directLocked"
          size="sm"
          :aria-label="$t('connections.detail.directTitle')"
          @update:model-value="(on: boolean) => { if (!directLocked) directConnect = on }"
        />
      </div>
      </template>
    </template>

    <!-- Documentation -->
    <div v-if="docText || venue.links?.officialDocs" class="border-t border-default pt-2">
      <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-0.5">
        <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ $t('connections.detail.documentation') }}
        </span>
        <a
          v-if="venue.links?.officialDocs"
          :href="venue.links.officialDocs.url"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
        >
          {{ venue.links.officialDocs.label }}
          <UIcon name="i-lucide-external-link" class="size-3 shrink-0" />
        </a>
      </div>
      <ConnectionsMarkdownView v-if="docText" :source="docText" class="mt-1" />
      <p v-else-if="!venue.links?.officialDocs" class="mt-1 px-0.5 text-[11px] text-dimmed">
        {{ $t('connections.detail.noDocs') }}
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
// Settings → Device: every native capability the app can use, in one place.
//
// The organising idea is that a native feature is only worth offering where it
// works, so each control asks its own capability first and either renders with an
// explanation of what's blocking it (push, which is fixable — install the app,
// allow notifications) or not at all (haptics on an iPhone, which never will be).
// A row of disabled switches would teach the user nothing; useNativeCapabilities
// exists so this panel can be specific instead.
//
// Anything needing a permission prompt is behind a button here rather than
// running at boot: a permission dialog the user didn't ask for is one they deny.
//
// "Supported" is not enough for the phone-only rows: desktop Chrome exposes
// navigator.vibrate, DeviceMotionEvent and screen.orientation.lock, none of which
// do anything useful on a laptop. So vibration and shake-to-report also need a
// touch-first device (primary pointer is coarse), and the landscape lock also needs
// the installed app — browsers only honour it there (or in fullscreen).
//
// Layout: one readable column. Install + native app as two equal-height cards,
// then each group as a heading over a card of rows (title + one-line description
// left, control right, centred), and the capability inventory folded away at the
// bottom — it is diagnostic, not a setting.

import { PUSH_TOPICS, type PushTopic } from '~/native/pushContract'
import { NATIVE_CAPABILITIES } from '~/native/capabilities'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const { probed, standalone, supported } = useNativeCapabilities()
const { hapticsEnabled, hapticsAvailable, haptic } = useHaptics()
const { keepAwake, wakeLockActive, wakeLockSupported } = useWakeLock()
const {
  pushSupported, pushSubscribed, pushBlockedBy, pushTopics, pushBusy,
  refreshPushState, subscribePush, unsubscribePush, savePushTopics, sendTestPush
} = usePushNotifications()
const osNotify = useOsNotifications()
const { shakeEnabled, shakeSupported, shakePermission, requestShakePermission } = useShakeGesture()
const { orientationLockSupported, orientationLocked, lockOrientation, unlockOrientation } = useDeviceSensors()
const { scannerSupported } = useBarcodeScanner()
const { contactsSupported, pickContacts, composeInvite } = useContactPicker()
const { nfcSupported, nfcBusy, writeNfcUrl } = useNfcShare()

const scanOpen = ref(false)

// ── device class ────────────────────────────────────────────────────────────
// Live, so a tablet that gains or loses its keyboard/trackpad re-decides.
const coarsePointer = ref(false)
let coarseQuery: MediaQueryList | null = null
const onPointerChange = () => { coarsePointer.value = coarseQuery?.matches === true }

onMounted(() => {
  void refreshPushState()
  if (typeof window.matchMedia === 'function') {
    coarseQuery = window.matchMedia('(pointer: coarse)')
    onPointerChange()
    coarseQuery.addEventListener?.('change', onPointerChange)
  }
})
onBeforeUnmount(() => coarseQuery?.removeEventListener?.('change', onPointerChange))

const showHaptics = computed(() => hapticsAvailable.value && coarsePointer.value)
const showShake = computed(() => shakeSupported.value && coarsePointer.value)
const showOrientation = computed(() => orientationLockSupported.value && coarsePointer.value && standalone.value)
const showPush = computed(() => pushSupported.value || pushBlockedBy.value === 'install')
const showInvite = computed(() => contactsSupported.value && auth.isAuthenticated.value)

const supportedCount = computed(() => Object.values(supported.value).filter(Boolean).length)


// ── push ────────────────────────────────────────────────────────────────────
const pushBlockedMessage = computed(() => {
  const reason = pushBlockedBy.value
  return reason === 'none' ? '' : t(`native.notifications.blocked.${reason}`)
})

async function togglePush() {
  if (pushSubscribed.value) {
    await unsubscribePush()
    return
  }
  const result = await subscribePush()
  if (!result.ok && result.reason) {
    notify({
      level: 'warn',
      title: t('native.notifications.push'),
      description: t(`native.notifications.blocked.${result.reason}`),
      source: 'native'
    })
  }
}

function topicOn(topic: PushTopic): boolean {
  return pushTopics.value.includes(topic)
}

async function toggleTopic(topic: PushTopic, on: boolean) {
  const next = on
    ? [...new Set([...pushTopics.value, topic])]
    : pushTopics.value.filter(x => x !== topic)
  await savePushTopics(next)
}

async function testPush() {
  try {
    await sendTestPush()
    notify({ level: 'success', title: t('native.notifications.testSent'), source: 'native', force: true })
  } catch (e) {
    notify({
      level: 'error',
      title: t('native.notifications.testFailed'),
      description: e instanceof Error ? e.message : String(e),
      source: 'native'
    })
  }
}

// ── haptics ─────────────────────────────────────────────────────────────────
/** Turning it ON demonstrates it — the switch is the one place where a buzz is
 *  the answer to "what does this do?". */
function toggleHaptics(on: boolean) {
  hapticsEnabled.value = on
  if (on) haptic('success')
}

// ── shake ───────────────────────────────────────────────────────────────────
// The switch IS the user gesture iOS requires for the motion permission, so the
// request has to happen inside this handler — not in a watcher downstream of it.
async function toggleShake(on: boolean) {
  if (!on) {
    shakeEnabled.value = false
    return
  }
  const granted = await requestShakePermission()
  shakeEnabled.value = granted
  if (!granted) {
    notify({ level: 'warn', title: t('native.feedback.shakeDenied'), source: 'native' })
  } else {
    haptic('success')
  }
}

// ── orientation ─────────────────────────────────────────────────────────────
async function toggleOrientation() {
  if (orientationLocked.value) {
    unlockOrientation()
    return
  }
  const ok = await lockOrientation('landscape')
  if (!ok) notify({ level: 'warn', title: t('native.screen.lockFailed'), source: 'native' })
}

// ── invite from contacts ────────────────────────────────────────────────────
async function inviteFromContacts() {
  const picked = await pickContacts(false)
  const contact = picked[0]
  if (!contact) {
    notify({ level: 'info', title: t('native.tools.inviteNoContact'), source: 'native', record: false })
    return
  }
  composeInvite(contact, {
    subject: t('native.tools.inviteSubject'),
    body: t('native.tools.inviteBody', { url: window.location.origin })
  })
}

// ── NFC ─────────────────────────────────────────────────────────────────────
async function writeProfileTag() {
  const ok = await writeNfcUrl(window.location.origin)
  notify({
    level: ok ? 'success' : 'error',
    title: ok ? t('native.tools.nfcWritten') : t('native.tools.nfcFailed'),
    source: 'native',
    force: true
  })
}
</script>

<template>
  <div class="settings-device mx-auto flex w-full max-w-3xl flex-col gap-6 p-2">
    <!-- Install leads the tab: it is the gate that unlocks push and badging on
         iOS. The native-app card sits beside it at equal height (auto-fit: a lone
         card takes the whole row when there is no native app to offer). -->
    <div class="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] items-stretch gap-3">
      <SettingsInstall />
      <SettingsNativeApps />
    </div>

    <p class="px-1 text-sm text-muted">{{ t('native.intro') }}</p>

    <!-- Notifications -->
    <section v-if="showPush || osNotify.supported" class="flex flex-col gap-2" data-testid="device-notifications">
      <h3 class="section-heading">
        <UIcon name="i-lucide-bell" class="size-4 text-muted" />
        {{ t('native.notifications.title') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <template v-if="showPush">
          <SettingsOptionRow
            :title="t('native.notifications.push')"
            :description="pushSubscribed ? t('native.notifications.pushOn') : t('native.notifications.pushHint')"
          >
            <template #note>
              <!-- Why it can't be turned on. Specific, and actionable where it can be. -->
              <p v-if="pushBlockedMessage && !pushSubscribed" class="mt-1 flex items-start gap-1 text-xs text-warning">
                <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" />
                <span>{{ pushBlockedMessage }}</span>
              </p>
            </template>
            <USwitch
              :model-value="pushSubscribed"
              :disabled="pushBusy || (pushBlockedBy !== 'none' && !pushSubscribed)"
              :aria-label="t('native.notifications.push')"
              @update:model-value="togglePush"
            />
          </SettingsOptionRow>

          <template v-if="pushSubscribed">
            <div class="px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-dimmed">
              {{ t('native.notifications.topics') }}
            </div>
            <SettingsOptionRow
              v-for="topic in PUSH_TOPICS"
              :key="topic"
              nested
              :title="t(`native.notifications.topic.${topic}`)"
            >
              <USwitch
                :model-value="topicOn(topic)"
                :aria-label="t(`native.notifications.topic.${topic}`)"
                @update:model-value="toggleTopic(topic, $event)"
              />
            </SettingsOptionRow>
            <div class="flex justify-end px-4 py-3">
              <UButton
                :label="t('native.notifications.test')"
                icon="i-lucide-send"
                size="sm"
                color="neutral"
                variant="subtle"
                :loading="pushBusy"
                @click="testPush"
              />
            </div>
          </template>
        </template>

        <!-- Local notifications: no server, works wherever Notification does. -->
        <SettingsOptionRow
          v-if="osNotify.supported"
          :title="t('native.notifications.local')"
          :description="t('native.notifications.localHint')"
        >
          <USwitch
            :model-value="osNotify.enabled.value"
            :aria-label="t('native.notifications.local')"
            @update:model-value="osNotify.toggle()"
          />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Screen -->
    <section v-if="wakeLockSupported || showOrientation" class="flex flex-col gap-2" data-testid="device-screen">
      <h3 class="section-heading">
        <UIcon name="i-lucide-monitor" class="size-4 text-muted" />
        {{ t('native.screen.title') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow
          v-if="wakeLockSupported"
          :title="t('native.screen.keepAwake')"
          :description="wakeLockActive ? t('native.screen.keepAwakeActive') : t('native.screen.keepAwakeHint')"
        >
          <USwitch v-model="keepAwake" :aria-label="t('native.screen.keepAwake')" />
        </SettingsOptionRow>

        <SettingsOptionRow
          v-if="showOrientation"
          :title="t('native.screen.landscape')"
          :description="t('native.screen.landscapeHint')"
          data-testid="device-orientation"
        >
          <UButton
            :label="orientationLocked ? t('native.screen.unlock') : t('native.screen.lock')"
            icon="i-lucide-rotate-ccw-square"
            size="sm"
            color="neutral"
            variant="subtle"
            @click="toggleOrientation"
          />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Feedback: phone-only, so touch-first devices only -->
    <section v-if="showHaptics || showShake" class="flex flex-col gap-2" data-testid="device-feedback">
      <h3 class="section-heading">
        <UIcon name="i-lucide-vibrate" class="size-4 text-muted" />
        {{ t('native.feedback.title') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow
          v-if="showHaptics"
          :title="t('native.feedback.haptics')"
          :description="t('native.feedback.hapticsHint')"
          data-testid="device-haptics"
        >
          <USwitch
            :model-value="hapticsEnabled"
            :aria-label="t('native.feedback.haptics')"
            @update:model-value="toggleHaptics"
          />
        </SettingsOptionRow>

        <SettingsOptionRow
          v-if="showShake"
          :title="t('native.feedback.shake')"
          :description="shakePermission === 'denied' ? t('native.feedback.shakeDenied') : t('native.feedback.shakeHint')"
          data-testid="device-shake"
        >
          <USwitch
            :model-value="shakeEnabled"
            :aria-label="t('native.feedback.shake')"
            @update:model-value="toggleShake"
          />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Tools -->
    <section v-if="scannerSupported || showInvite || nfcSupported" class="flex flex-col gap-2" data-testid="device-tools">
      <h3 class="section-heading">
        <UIcon name="i-lucide-wrench" class="size-4 text-muted" />
        {{ t('native.tools.title') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow
          v-if="scannerSupported"
          :title="t('native.tools.scan')"
          :description="t('native.tools.scanHint')"
        >
          <UButton
            :label="t('native.tools.scan')"
            icon="i-lucide-scan-line"
            size="sm"
            color="neutral"
            variant="subtle"
            @click="scanOpen = true"
          />
        </SettingsOptionRow>

        <SettingsOptionRow
          v-if="showInvite"
          :title="t('native.tools.invite')"
          :description="t('native.tools.inviteHint')"
        >
          <UButton
            :label="t('native.tools.invite')"
            icon="i-lucide-contact"
            size="sm"
            color="neutral"
            variant="subtle"
            @click="inviteFromContacts"
          />
        </SettingsOptionRow>

        <SettingsOptionRow
          v-if="nfcSupported"
          :title="t('native.tools.nfc')"
          :description="t('native.tools.nfcHint')"
        >
          <UButton
            :label="t('native.tools.nfcWrite')"
            icon="i-lucide-nfc"
            size="sm"
            color="neutral"
            variant="subtle"
            :loading="nfcBusy"
            @click="writeProfileTag"
          />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- The inventory. Last, and folded: it explains everything above, but it is
         diagnostic information, not something to set. -->
    <details v-if="probed" class="capabilities group settings-card" data-testid="device-capabilities">
      <summary class="flex min-h-14 cursor-pointer select-none list-none items-center gap-3 px-4 py-3">
        <UIcon name="i-lucide-cpu" class="size-[18px] shrink-0 text-muted" />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium text-highlighted">{{ t('native.capabilities.title') }}</span>
          <span class="block text-xs text-muted">
            {{ t('native.capabilities.summary', { n: supportedCount, total: NATIVE_CAPABILITIES.length }) }}
          </span>
        </span>
        <UIcon name="i-lucide-chevron-down" class="size-4 shrink-0 text-dimmed transition-transform group-open:rotate-180" />
      </summary>
      <div class="border-t border-default p-4">
        <NativeCapabilityList />
      </div>
    </details>

    <NativeScanModal v-model="scanOpen" />
  </div>
</template>

<style scoped>
.section-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding-inline: 0.25rem;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}

/* A grouped card of rows: one border, hairlines between rows. */
.settings-card {
  overflow: hidden;
  border-radius: 0.75rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklch, var(--ui-bg-elevated) 30%, transparent);
}

.capabilities > summary::-webkit-details-marker {
  display: none;
}
.capabilities > summary:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}
</style>

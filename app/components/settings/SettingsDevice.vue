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

import { PUSH_TOPICS, type PushTopic } from '~/native/pushContract'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const { probed } = useNativeCapabilities()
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

onMounted(() => { void refreshPushState() })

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
  <div class="panel-page-sections p-2">
    <!-- Install leads the tab: it is the gate that unlocks push and badging on
         iOS, so it sits above even the intro copy rather than below it. -->
    <SettingsInstall />
    <!-- The native app for this device: the store on a phone, the download on a computer. -->
    <SettingsNativeApps />

    <p class="px-1 pb-2 text-xs text-dimmed">{{ t('native.intro') }}</p>

    <!-- Notifications -->
    <section v-if="pushSupported || osNotify.supported" class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('native.notifications.title') }}</div>
      <div class="flex flex-col gap-2 px-1">
        <template v-if="pushSupported || pushBlockedBy === 'install'">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('native.notifications.push') }}</span>
              <p class="text-xs text-dimmed">
                {{ pushSubscribed ? t('native.notifications.pushOn') : t('native.notifications.pushHint') }}
              </p>
            </div>
            <USwitch
              :model-value="pushSubscribed"
              :disabled="pushBusy || (pushBlockedBy !== 'none' && !pushSubscribed)"
              size="sm"
              class="mt-0.5 shrink-0"
              @update:model-value="togglePush"
            />
          </div>

          <!-- Why it can't be turned on. Specific, and actionable where it can be. -->
          <p v-if="pushBlockedMessage && !pushSubscribed" class="flex items-start gap-1 text-xs text-warning">
            <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" />
            <span>{{ pushBlockedMessage }}</span>
          </p>

          <template v-if="pushSubscribed">
            <span class="pt-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">
              {{ t('native.notifications.topics') }}
            </span>
            <div class="flex flex-col gap-1.5">
              <div v-for="topic in PUSH_TOPICS" :key="topic" class="flex items-center justify-between gap-2">
                <span class="min-w-0 truncate text-xs text-muted">{{ t(`native.notifications.topic.${topic}`) }}</span>
                <USwitch
                  :model-value="topicOn(topic)"
                  size="sm"
                  class="shrink-0"
                  @update:model-value="toggleTopic(topic, $event)"
                />
              </div>
            </div>
            <UButton
              :label="t('native.notifications.test')"
              icon="i-lucide-send"
              size="xs"
              color="neutral"
              variant="subtle"
              class="w-fit"
              :loading="pushBusy"
              @click="testPush"
            />
          </template>
        </template>

        <!-- Local notifications: no server, works wherever Notification does. -->
        <div v-if="osNotify.supported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.notifications.local') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.notifications.localHint') }}</p>
          </div>
          <USwitch
            :model-value="osNotify.enabled.value"
            size="sm"
            class="mt-0.5 shrink-0"
            @update:model-value="osNotify.toggle()"
          />
        </div>
      </div>
    </section>

    <!-- Screen -->
    <section v-if="wakeLockSupported || orientationLockSupported" class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('native.screen.title') }}</div>
      <div class="flex flex-col gap-2 px-1">
        <div v-if="wakeLockSupported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.screen.keepAwake') }}</span>
            <p class="text-xs text-dimmed">
              {{ wakeLockActive ? t('native.screen.keepAwakeActive') : t('native.screen.keepAwakeHint') }}
            </p>
          </div>
          <USwitch v-model="keepAwake" size="sm" class="mt-0.5 shrink-0" />
        </div>

        <div v-if="orientationLockSupported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.screen.landscape') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.screen.landscapeHint') }}</p>
          </div>
          <UButton
            :label="orientationLocked ? t('native.screen.unlock') : t('native.screen.lock')"
            icon="i-lucide-rotate-ccw-square"
            size="xs"
            color="neutral"
            variant="subtle"
            class="mt-0.5 shrink-0"
            @click="toggleOrientation"
          />
        </div>
      </div>
    </section>

    <!-- Feedback -->
    <section v-if="hapticsAvailable || shakeSupported" class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('native.feedback.title') }}</div>
      <div class="flex flex-col gap-2 px-1">
        <div v-if="hapticsAvailable" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.feedback.haptics') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.feedback.hapticsHint') }}</p>
          </div>
          <USwitch
            :model-value="hapticsEnabled"
            size="sm"
            class="mt-0.5 shrink-0"
            @update:model-value="toggleHaptics"
          />
        </div>

        <div v-if="shakeSupported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.feedback.shake') }}</span>
            <p class="text-xs text-dimmed">
              {{ shakePermission === 'denied' ? t('native.feedback.shakeDenied') : t('native.feedback.shakeHint') }}
            </p>
          </div>
          <USwitch
            :model-value="shakeEnabled"
            size="sm"
            class="mt-0.5 shrink-0"
            @update:model-value="toggleShake"
          />
        </div>
      </div>
    </section>

    <!-- Tools -->
    <section v-if="scannerSupported || contactsSupported || nfcSupported" class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('native.tools.title') }}</div>
      <div class="flex flex-col gap-2 px-1">
        <div v-if="scannerSupported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.tools.scan') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.tools.scanHint') }}</p>
          </div>
          <UButton
            :label="t('native.tools.scan')"
            icon="i-lucide-scan-line"
            size="xs"
            color="neutral"
            variant="subtle"
            class="mt-0.5 shrink-0"
            @click="scanOpen = true"
          />
        </div>

        <div v-if="contactsSupported && auth.isAuthenticated.value" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.tools.invite') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.tools.inviteHint') }}</p>
          </div>
          <UButton
            :label="t('native.tools.invite')"
            icon="i-lucide-contact"
            size="xs"
            color="neutral"
            variant="subtle"
            class="mt-0.5 shrink-0"
            @click="inviteFromContacts"
          />
        </div>

        <div v-if="nfcSupported" class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('native.tools.nfc') }}</span>
            <p class="text-xs text-dimmed">{{ t('native.tools.nfcHint') }}</p>
          </div>
          <UButton
            :label="t('native.tools.nfcWrite')"
            icon="i-lucide-nfc"
            size="xs"
            color="neutral"
            variant="subtle"
            class="mt-0.5 shrink-0"
            :loading="nfcBusy"
            @click="writeProfileTag"
          />
        </div>
      </div>
    </section>

    <!-- The inventory. Last, because it explains everything above. -->
    <section v-if="probed" class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('native.capabilities.title') }}</div>
      <div class="px-1">
        <NativeCapabilityList />
      </div>
    </section>

    <NativeScanModal v-model="scanOpen" />
  </div>
</template>

<script setup lang="ts">
// Settings → Devices: every browser signed in to this account, where it connects
// from, when it last did, and the controls to end a session or block an address.
//
// Reads useDevices (the shared singleton the boot plugin also feeds), so the list
// is already live: a device signing in elsewhere appears without a refresh, and a
// revoke here reaches that device over the same channel.
//
// The order is deliberate — this device first, then the other active sessions,
// then a collapsed section for ended ones. Someone opening this panel is usually
// asking one question ("is anything here not me?"), so the answer to it is at the
// top and the archive is out of the way.

import { computed, onMounted, ref } from 'vue'
import type { DeviceRecord } from '~/devices/deviceContract'
import { majorVersion, platformIcon, platformLabel } from '~/devices/userAgent'

const { t, locale } = useI18n({ useScope: 'global' })
const {
  activeDevices,
  revokedDevices,
  blocks,
  loading,
  loaded,
  error,
  myKey,
  isOnline,
  loginsFor,
  load,
  revoke,
  revokeOthers,
  remove,
  block,
  unblock
} = useDevices()
const { relativeTime } = useRelativeTime(() => t('settings.devices.justNow'), { locale: () => locale.value })

onMounted(() => {
  // Re-read on every open: Realtime never replays what a dead socket missed, and
  // a phone that checked in while this tab's channel was asleep would otherwise
  // stay invisible until a full reload. Live patches cover the steady state.
  void load()
})

const busy = ref<string | null>(null)
/** Which device's login history is expanded (one at a time — the panel is narrow). */
const expanded = ref<string | null>(null)
const confirmRevokeAll = ref(false)
const blockIp = ref('')
const blockNote = ref('')
const blockError = ref('')
const blocking = ref(false)

const isMine = (d: DeviceRecord) => d.deviceKey === myKey.value
const otherActive = computed(() => activeDevices.value.filter((d) => !isMine(d)))
const thisOne = computed(() => activeDevices.value.find(isMine) ?? null)

/** "Barcelona, Spain" / "Spain" / "" — whatever the edge actually knew. */
function locationLabel(d: { city: string | null; region: string | null; country: string | null; countryCode: string | null }): string {
  const place = d.city ?? d.region
  const country = d.country ?? d.countryCode
  return [place, country].filter(Boolean).join(', ')
}

/** "Chrome 141 · Windows 11" — the human-readable identity of a device. */
function deviceTitle(d: DeviceRecord): string {
  const browser = d.browser ? [d.browser, majorVersion(d.browserVersion)].filter(Boolean).join(' ') : null
  const os = d.platform === 'unknown' ? null : [platformLabel(d.platform), d.osVersion].filter(Boolean).join(' ')
  if (browser && os) return `${browser} · ${os}`
  return browser ?? os ?? t('settings.devices.unknownDevice')
}

function toggleHistory(id: string): void {
  expanded.value = expanded.value === id ? null : id
}

async function act(id: string, fn: () => Promise<boolean>): Promise<void> {
  busy.value = id
  try {
    await fn()
  } finally {
    busy.value = null
  }
}

async function signOutEverywhereElse(): Promise<void> {
  busy.value = 'all'
  try {
    await revokeOthers()
  } finally {
    busy.value = null
  }
}

async function addBlock(): Promise<void> {
  const ip = blockIp.value.trim()
  if (!ip) return
  blocking.value = true
  blockError.value = ''
  try {
    const ok = await block(ip, blockNote.value.trim() || undefined)
    if (ok) {
      blockIp.value = ''
      blockNote.value = ''
    } else {
      blockError.value = error.value ?? t('settings.devices.blocks.failed')
    }
  } finally {
    blocking.value = false
  }
}

/** Prefill the block field from a device row — the common path into blocking. */
function blockFrom(d: DeviceRecord): void {
  if (!d.ip) return
  blockIp.value = d.ip
  blockNote.value = deviceTitle(d)
}
</script>

<template>
  <div class="flex flex-col gap-4 p-2">
    <!-- Intro -->
    <section class="flex items-start gap-2 px-1">
      <UIcon name="i-lucide-monitor-smartphone" class="mt-0.5 size-4 shrink-0 text-muted" />
      <p class="min-w-0 text-xs text-dimmed">{{ t('settings.devices.intro') }}</p>
    </section>

    <div v-if="loading && !loaded" class="flex items-center gap-2 px-1 py-4 text-xs text-dimmed">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      {{ t('settings.devices.loading') }}
    </div>

    <div
      v-else-if="error && !loaded"
      class="flex items-start gap-2 rounded-md border border-error/40 bg-error/5 p-3"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-error" />
      <div class="min-w-0 flex-1">
        <p class="text-xs text-highlighted">{{ error }}</p>
        <UButton
          :label="t('settings.devices.retry')"
          icon="i-lucide-rotate-ccw"
          color="neutral"
          variant="subtle"
          size="3xs"
          class="mt-2"
          @click="load()"
        />
      </div>
    </div>

    <template v-else>
      <!-- This device -->
      <section v-if="thisOne" class="flex flex-col gap-1.5">
        <div class="px-1 text-xs font-medium text-muted">{{ t('settings.devices.thisDevice') }}</div>
        <SettingsDeviceRow
          :device="thisOne"
          :is-current="true"
          :online="true"
          :busy="busy === thisOne.id"
          :expanded="expanded === thisOne.id"
          :logins="loginsFor(thisOne.id)"
          :relative-time="relativeTime"
          :title="deviceTitle(thisOne)"
          :icon="platformIcon(thisOne.platform, thisOne.deviceType)"
          :location="locationLabel(thisOne)"
          @toggle="toggleHistory(thisOne.id)"
        />
      </section>

      <!-- Other active sessions -->
      <section class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2 px-1">
          <span class="text-xs font-medium text-muted">
            {{ t('settings.devices.otherDevices') }}
            <span v-if="otherActive.length" class="text-dimmed">({{ otherActive.length }})</span>
          </span>
          <UButton
            v-if="otherActive.length"
            :label="t('settings.devices.signOutAll')"
            icon="i-lucide-log-out"
            color="error"
            variant="ghost"
            size="3xs"
            :loading="busy === 'all'"
            @click="confirmRevokeAll = true"
          />
        </div>

        <p v-if="!otherActive.length" class="px-1 text-xs text-dimmed">
          {{ t('settings.devices.noOthers') }}
        </p>

        <SettingsDeviceRow
          v-for="d in otherActive"
          :key="d.id"
          :device="d"
          :is-current="false"
          :online="isOnline(d)"
          :busy="busy === d.id"
          :expanded="expanded === d.id"
          :logins="loginsFor(d.id)"
          :relative-time="relativeTime"
          :title="deviceTitle(d)"
          :icon="platformIcon(d.platform, d.deviceType)"
          :location="locationLabel(d)"
          @toggle="toggleHistory(d.id)"
          @revoke="act(d.id, () => revoke(d.id))"
          @block="blockFrom(d)"
        />
      </section>

      <!-- Ended sessions -->
      <section v-if="revokedDevices.length" class="flex flex-col gap-1.5">
        <div class="px-1 text-xs font-medium text-muted">
          {{ t('settings.devices.signedOutDevices') }}
          <span class="text-dimmed">({{ revokedDevices.length }})</span>
        </div>
        <SettingsDeviceRow
          v-for="d in revokedDevices"
          :key="d.id"
          :device="d"
          :is-current="d.deviceKey === myKey"
          :online="false"
          :busy="busy === d.id"
          :expanded="expanded === d.id"
          :logins="loginsFor(d.id)"
          :relative-time="relativeTime"
          :title="deviceTitle(d)"
          :icon="platformIcon(d.platform, d.deviceType)"
          :location="locationLabel(d)"
          @toggle="toggleHistory(d.id)"
          @remove="act(d.id, () => remove(d.id))"
          @block="blockFrom(d)"
        />
      </section>

      <!-- Blocked addresses -->
      <section class="flex flex-col gap-1.5">
        <div class="px-1 text-xs font-medium text-muted">{{ t('settings.devices.blocks.title') }}</div>
        <p class="px-1 text-xs text-dimmed">{{ t('settings.devices.blocks.hint') }}</p>

        <ul v-if="blocks.length" class="flex flex-col gap-1">
          <li
            v-for="b in blocks"
            :key="b.id"
            class="flex items-center gap-2 rounded-md border border-default bg-elevated/40 px-2 py-1.5"
          >
            <UIcon name="i-lucide-shield-ban" class="size-3.5 shrink-0 text-error" />
            <div class="min-w-0 flex-1">
              <p class="truncate font-mono text-[11px] text-highlighted">{{ b.ip }}</p>
              <p v-if="b.note" class="truncate text-[11px] text-dimmed">{{ b.note }}</p>
            </div>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :aria-label="t('settings.devices.blocks.remove')"
              @click="unblock(b.id)"
            />
          </li>
        </ul>

        <div class="flex flex-col gap-1.5 px-1">
          <div class="flex items-center gap-1.5">
            <UInput
              v-model="blockIp"
              :placeholder="t('settings.devices.blocks.placeholder')"
              size="xs"
              class="flex-1 font-mono"
              @keydown.enter="addBlock()"
            />
            <UButton
              :label="t('settings.devices.blocks.add')"
              icon="i-lucide-shield-ban"
              color="error"
              variant="subtle"
              size="xs"
              :loading="blocking"
              :disabled="!blockIp.trim()"
              @click="addBlock()"
            />
          </div>
          <UInput
            v-if="blockIp.trim()"
            v-model="blockNote"
            :placeholder="t('settings.devices.blocks.notePlaceholder')"
            size="xs"
          />
          <p v-if="blockError" class="text-[11px] text-error">{{ blockError }}</p>
        </div>
      </section>
    </template>

    <UiConfirmModal
      v-model:open="confirmRevokeAll"
      :title="t('settings.devices.signOutAllTitle')"
      :description="t('settings.devices.signOutAllDescription')"
      :confirm-label="t('settings.devices.signOutAll')"
      confirm-icon="i-lucide-log-out"
      @confirm="signOutEverywhereElse()"
    />
  </div>
</template>

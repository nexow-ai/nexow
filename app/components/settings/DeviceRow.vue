<script setup lang="ts">
// One device in Settings → Devices, plus its (collapsible) login history.
//
// Presentation only: every label is computed by the parent, which owns the
// formatters, so this file stays a layout and the "what does this UA mean" logic
// lives in one place (app/devices/userAgent.ts). Actions are emitted, not
// performed — the parent owns the busy state and the confirmations.
//
// The live dot is presence (a tab connected right now); "last seen" is the durable
// fallback for everything else. They are deliberately different signals: presence
// disappears the moment a laptop lid closes, which is the honest answer to
// "connected now", while last_seen_at answers "when was it last here".

import { computed, ref } from 'vue'
import type { DeviceLoginRecord, DeviceRecord } from '~/devices/deviceContract'

const props = defineProps<{
  device: DeviceRecord
  /** The browser this panel is being viewed in. */
  isCurrent: boolean
  online: boolean
  busy: boolean
  expanded: boolean
  logins: DeviceLoginRecord[]
  title: string
  icon: string
  location: string
  relativeTime: (value: string | number | null | undefined) => string
}>()

const emit = defineEmits<{
  toggle: []
  revoke: []
  remove: []
  block: []
}>()

const { t } = useI18n({ useScope: 'global' })
const confirmRevoke = ref(false)

const revoked = computed(() => !!props.device.revokedAt)

/** Absolute timestamp for the tooltip — the relative label is for scanning. */
function exactTime(value: string | null): string {
  if (!value) return ''
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? '' : new Date(parsed).toLocaleString()
}

function loginLine(l: DeviceLoginRecord): string {
  const place = [l.city ?? l.region, l.country ?? l.countryCode].filter(Boolean).join(', ')
  return [l.ip, place].filter(Boolean).join(' · ')
}
</script>

<template>
  <div
    class="flex flex-col rounded-md border px-2 py-2"
    :class="[
      revoked ? 'border-default/60 bg-elevated/20 opacity-70' : 'border-default bg-elevated/40',
      isCurrent && !revoked ? 'ring-1 ring-primary/40' : ''
    ]"
  >
    <div class="flex items-start gap-2">
      <div class="relative mt-0.5 shrink-0">
        <UIcon :name="icon" class="size-4" :class="revoked ? 'text-dimmed' : 'text-muted'" />
        <!-- Connected right now (presence), not "recently" -->
        <span
          v-if="online"
          class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-success ring-2 ring-default"
          :aria-label="t('settings.devices.online')"
        />
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <p class="truncate text-xs font-medium text-highlighted">{{ title }}</p>
          <UBadge v-if="isCurrent" :label="t('settings.devices.current')" color="primary" variant="subtle" size="sm" />
          <UBadge
            v-else-if="revoked"
            :label="device.revokedReason === 'ip_blocked' ? t('settings.devices.blockedBadge') : t('settings.devices.signedOutBadge')"
            color="neutral"
            variant="subtle"
            size="sm"
          />
        </div>

        <!-- Where it connects from -->
        <p class="truncate text-[11px] text-dimmed">
          <template v-if="device.ip">
            <span class="font-mono">{{ device.ip }}</span>
            <template v-if="location"> · {{ location }}</template>
          </template>
          <template v-else>{{ t('settings.devices.noIp') }}</template>
        </p>

        <!-- When -->
        <p class="truncate text-[11px] text-dimmed">
          <span v-if="online" class="text-success">{{ t('settings.devices.online') }}</span>
          <span v-else :title="exactTime(device.lastSeenAt)">
            {{ t('settings.devices.lastSeen', { time: relativeTime(device.lastSeenAt) }) }}
          </span>
          <span :title="exactTime(device.lastLoginAt)">
            · {{ t('settings.devices.lastLogin', { time: relativeTime(device.lastLoginAt) }) }}
          </span>
        </p>
      </div>

      <!-- Actions -->
      <div class="flex shrink-0 items-center gap-0.5">
        <UButton
          v-if="logins.length"
          :icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-history'"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="t('settings.devices.history')"
          @click="emit('toggle')"
        />
        <UButton
          v-if="device.ip && !isCurrent"
          icon="i-lucide-shield-ban"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :aria-label="t('settings.devices.blockThisIp')"
          @click="emit('block')"
        />
        <UButton
          v-if="!revoked && !isCurrent"
          icon="i-lucide-log-out"
          color="error"
          variant="ghost"
          size="3xs"
          square
          :loading="busy"
          :aria-label="t('settings.devices.signOut')"
          @click="confirmRevoke = true"
        />
        <UButton
          v-if="revoked && !isCurrent"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          :loading="busy"
          :aria-label="t('settings.devices.remove')"
          @click="emit('remove')"
        />
      </div>
    </div>

    <!-- Login history -->
    <ul v-if="expanded && logins.length" class="mt-2 flex flex-col gap-1 border-t border-default pt-2">
      <li v-for="l in logins" :key="l.id" class="flex items-start gap-1.5">
        <UIcon
          :name="l.kind === 'blocked' ? 'i-lucide-shield-ban' : l.kind === 'resume' ? 'i-lucide-refresh-cw' : 'i-lucide-log-in'"
          class="mt-0.5 size-3 shrink-0"
          :class="l.kind === 'blocked' ? 'text-error' : 'text-dimmed'"
        />
        <div class="min-w-0 flex-1">
          <p class="truncate text-[11px] text-muted" :title="exactTime(l.occurredAt)">
            {{ t(`settings.devices.loginKind.${l.kind}`) }} · {{ relativeTime(l.occurredAt) }}
          </p>
          <p v-if="loginLine(l)" class="truncate font-mono text-[11px] text-dimmed">{{ loginLine(l) }}</p>
        </div>
      </li>
    </ul>

    <UiConfirmModal
      v-model:open="confirmRevoke"
      :title="t('settings.devices.signOutTitle')"
      :description="t('settings.devices.signOutDescription', { device: title })"
      :confirm-label="t('settings.devices.signOut')"
      confirm-icon="i-lucide-log-out"
      @confirm="emit('revoke')"
    />
  </div>
</template>

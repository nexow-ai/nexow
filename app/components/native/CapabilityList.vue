<script setup lang="ts">
// The honest inventory: every native capability, grouped, with what THIS browser
// actually does about it.
//
// This exists because support is genuinely confusing — the same account on an
// iPhone, an Android phone and a laptop gets three different feature sets, and
// without this the difference reads as bugs ("why is there no vibration switch
// on my iPad?"). Showing the matrix turns a mystery into a fact.
//
// Support and permission are separate columns of the same answer: "Available"
// means the API exists, "Blocked" means the user said no to it, "Install first"
// means iOS will expose it once the app is on the home screen.
//
// Drawn as a grid of chips (icon + name, then a status pill: coloured dot + word)
// per group, so it scans at a glance instead of reading like a long flat list.

import {
  NATIVE_GROUP_ORDER,
  nativeCapabilitiesByGroup,
  type NativeCapabilityId
} from '~/native/capabilities'

const { t } = useI18n({ useScope: 'global' })
const { isSupported, permission, unavailableReason } = useNativeCapabilities()

type Status = 'granted' | 'supported' | 'prompt' | 'denied' | 'install' | 'unsupported'

function statusFor(id: NativeCapabilityId): Status {
  const reason = unavailableReason(id)
  if (reason === 'install') return 'install'
  if (reason === 'denied') return 'denied'
  if (!isSupported(id)) return 'unsupported'
  const perm = permission(id)
  if (perm === 'granted') return 'granted'
  if (perm === 'prompt') return 'prompt'
  return 'supported'
}

const LABEL: Record<Status, string> = {
  granted: 'native.capabilities.granted',
  supported: 'native.capabilities.supported',
  prompt: 'native.capabilities.prompt',
  denied: 'native.capabilities.denied',
  install: 'native.capabilities.installedOnly',
  unsupported: 'native.capabilities.unsupported'
}

/** The pill's dot. Background-only, so the word keeps the one text tone. */
const DOT: Record<Status, string> = {
  granted: 'bg-success',
  supported: 'bg-success',
  prompt: 'bg-(--ui-text-muted)',
  denied: 'bg-error',
  install: 'bg-warning',
  unsupported: 'bg-(--ui-text-dimmed)'
}

const TONE: Record<Status, string> = {
  granted: 'text-success',
  supported: 'text-success',
  prompt: 'text-muted',
  denied: 'text-error',
  install: 'text-warning',
  unsupported: 'text-dimmed'
}

const groups = computed(() =>
  NATIVE_GROUP_ORDER.map(group => ({
    group,
    label: t(`native.capabilities.group.${group}`),
    items: nativeCapabilitiesByGroup(group).map(cap => ({
      id: cap.id,
      icon: cap.icon,
      label: t(`native.capabilities.cap.${cap.id}`),
      status: statusFor(cap.id)
    }))
  }))
)
</script>

<template>
  <div class="flex flex-col gap-4">
    <div v-for="g in groups" :key="g.group" class="flex flex-col gap-2">
      <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ g.label }}</span>
      <ul class="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
        <li
          v-for="item in g.items"
          :key="item.id"
          class="cap-chip flex flex-col gap-1.5 rounded-lg border border-default px-3 py-2"
          :class="item.status === 'unsupported' ? 'bg-transparent' : 'bg-elevated/40'"
          :data-capability="item.id"
          :data-status="item.status"
        >
          <span class="flex min-w-0 items-center gap-2">
            <UIcon
              :name="item.icon"
              class="size-4 shrink-0"
              :class="item.status === 'unsupported' ? 'text-dimmed' : 'text-muted'"
            />
            <span
              class="truncate text-sm"
              :class="item.status === 'unsupported' ? 'text-dimmed' : 'text-highlighted'"
            >
              {{ item.label }}
            </span>
          </span>
          <span class="cap-status inline-flex items-center gap-1.5 text-xs font-medium" :class="TONE[item.status]">
            <span class="size-1.5 shrink-0 rounded-full" :class="DOT[item.status]" aria-hidden="true" />
            {{ t(LABEL[item.status]) }}
          </span>
        </li>
      </ul>
    </div>
  </div>
</template>

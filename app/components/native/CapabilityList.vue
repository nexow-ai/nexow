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
  <div class="flex flex-col gap-2.5">
    <div v-for="g in groups" :key="g.group" class="flex flex-col gap-1">
      <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ g.label }}</span>
      <div
        v-for="item in g.items"
        :key="item.id"
        class="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 odd:bg-elevated/40"
      >
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon
            :name="item.icon"
            class="size-3.5 shrink-0"
            :class="item.status === 'unsupported' ? 'text-dimmed' : 'text-muted'"
          />
          <span class="truncate text-xs" :class="item.status === 'unsupported' ? 'text-dimmed' : 'text-muted'">
            {{ item.label }}
          </span>
        </span>
        <span class="shrink-0 text-[10px] font-medium" :class="TONE[item.status]">
          {{ t(LABEL[item.status]) }}
        </span>
      </div>
    </div>
  </div>
</template>

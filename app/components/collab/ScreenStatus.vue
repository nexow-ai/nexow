<script setup lang="ts">
// What a shared screen tells you about itself, bottom-left of the canvas.
//
// Two states, both of which would otherwise be silent failures:
//
//   VIEWING   every gesture is refused and nothing says why. The chip names the
//             state AND offers a way out — asking the owner for edit access.
//             A refusal that routes somewhere is the same principle TierGate
//             applies to a plan: a lock is never a dead end.
//   PAUSED    the owner's plan lapsed. Nothing is lost and nothing is deleted, so
//             the copy says so plainly rather than looking like a failure.
//
// Small, quiet, and out of the way: this sits over someone's work.

import { computed, ref } from 'vue'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { notify } from '~/utils/notify'

const props = defineProps<{ dashboard: Dashboard }>()

const { t } = useI18n({ useScope: 'global' })
const collab = useScreenCollab()
const screens = useCollabScreens()

const sessionId = computed(() => props.dashboard.collabId ?? null)
const membership = computed(() => (sessionId.value ? screens.membership(sessionId.value) : null))
const paused = computed(() => membership.value?.status === 'paused')
const viewing = computed(() => !!sessionId.value && !paused.value && !screens.canWrite(sessionId.value!))

const room = useCollabSession(sessionId)
const asked = ref(false)

const ownerName = computed(() => {
  const id = membership.value?.ownerId
  return room.people.value.find((p) => p.id === id)?.name
    ?? collab.joined.value.find((s) => s.id === sessionId.value)?.ownerName
    ?? ''
})

function askToEdit(): void {
  if (asked.value) return
  asked.value = true
  room.sendEvent('ask', {})
  notify({
    level: 'info',
    kind: 'system',
    source: 'collab',
    title: t('collab.role.requestSent', { name: ownerName.value })
  })
}

// The owner's side of that request. Answered from the toast, so granting takes
// one click from wherever they happen to be looking.
room.onEvent((event, _payload, from) => {
  if (event !== 'ask') return
  const current = sessionId.value
  if (!current || membership.value?.role !== 'owner') return
  notify({
    level: 'info',
    kind: 'system',
    source: 'collab',
    duration: 0,
    title: t('collab.role.requestReceived', { name: from.name, screen: props.dashboard.name }),
    actions: [
      {
        label: t('collab.role.grant'),
        onClick: () => {
          void collab.setRole(current, from.id, 'editor')
        }
      },
      { label: t('collab.role.deny'), onClick: () => {} }
    ]
  })
})
</script>

<template>
  <div
    v-if="paused || viewing"
    class="pointer-events-auto absolute bottom-3 left-3 z-40 flex items-center gap-1.5 rounded-full border border-default bg-default/85 px-2 py-1 text-[11px] shadow-sm backdrop-blur"
  >
    <template v-if="paused">
      <UIcon name="i-lucide-pause" class="size-3 shrink-0 text-muted" />
      <span class="text-muted">{{ t('collab.lapsed.guestBody', { name: ownerName }) }}</span>
    </template>
    <template v-else>
      <UIcon name="i-lucide-eye" class="size-3 shrink-0 text-muted" />
      <UTooltip :text="t('collab.role.viewerHint', { name: ownerName })">
        <span class="text-muted">{{ t('collab.role.viewerChip') }}</span>
      </UTooltip>
      <span class="text-dimmed">·</span>
      <button
        type="button"
        class="underline-offset-2 hover:underline disabled:no-underline disabled:opacity-60"
        :disabled="asked"
        @click="askToEdit"
      >
        {{ asked ? t('collab.role.requestSent', { name: ownerName }) : t('collab.role.requestEdit') }}
      </button>
    </template>
  </div>
</template>

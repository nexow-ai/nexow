<script setup lang="ts">
// App-root host for DM calls: the ring cards for incoming calls and the floating call panel.
// Mounted once (app.vue), never unmounts, so a call survives navigation. Kwami's presence is
// always shown to everyone (a banner while it is transcribing or listening) — never hidden.
import { useCall, callsConfigured } from '~/composables/community/useCall'
import { useIncomingCalls, type IncomingCall } from '~/composables/community/useIncomingCalls'
import { declineCall, type KwamiMode } from '~/community/calls/callApi'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const call = useCall()
const { incoming, start: startRings, stop: stopRings, drop } = useIncomingCalls()

// Read once in script rather than called from the template: the template's
// `$setup.callsConfigured()` came back undefined under SSR and took every
// server-rendered page (public profiles, /community) down with a 500.
const callsOn = callsConfigured()

watch(() => auth.userId.value, (uid) => {
  if (uid && callsOn) startRings()
  else stopRings()
}, { immediate: true })

// A ring raises an OS banner when this tab is hidden (the visible tab already shows the card),
// and expires on its own after a minute if the realtime "call ended" event never arrives.
const { notifyOs } = useOsNotifications()
const RING_TTL_MS = 60_000
const rungFor = new Set<string>()
watch(incoming, (list) => {
  for (const c of list) {
    if (rungFor.has(c.callId)) continue
    rungFor.add(c.callId)
    notifyOs(
      c.name || t('account.messages.unnamed'),
      t(c.kind === 'group' ? 'account.messages.calls.incomingGroup' : c.media === 'video' ? 'account.messages.calls.incomingVideo' : 'account.messages.calls.incomingAudio'),
      { tag: `call-${c.callId}` }
    )
    setTimeout(() => drop(c.callId), RING_TTL_MS)
  }
}, { deep: true })

const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, 1000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

const elapsed = computed(() => {
  if (!call.startedAt.value) return ''
  const s = Math.max(0, Math.floor((now.value - call.startedAt.value) / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

function nameOf(id: string): string {
  return call.people.value[id]?.name || t('account.messages.unnamed')
}

async function answer(c: IncomingCall, video: boolean): Promise<void> {
  drop(c.callId)
  await call.accept(c.callId, video, [{ id: c.initiatorId, name: c.name, avatarUrl: c.avatarUrl }], c.kind)
}
async function decline(c: IncomingCall): Promise<void> {
  drop(c.callId)
  try { await declineCall(c.callId) } catch { /* it times out as missed */ }
}

const kwamiItems = computed(() => {
  const modes: KwamiMode[] = ['talk', 'notes', 'silent']
  return [
    modes.map((m) => ({
      label: t(`account.messages.calls.kwamiModes.${m}`),
      icon: call.kwamiMode.value === m ? 'i-lucide-check' : undefined,
      onSelect: () => { void call.setKwamiMode(m) }
    })),
    ...(call.kwamiMode.value !== 'off'
      ? [[{ label: t('account.messages.calls.kwamiModes.off'), icon: 'i-lucide-log-out', onSelect: () => { void call.setKwamiMode('off') } }]]
      : [])
  ]
})

const panelOpen = computed(() => call.phase.value !== 'idle')
const ringing = computed(() => incoming.value.filter(() => !call.busy.value))
</script>

<template>
  <div v-if="callsOn">
    <!-- Incoming rings -->
    <div v-if="ringing.length" class="fixed right-3 top-3 z-[70] flex w-72 flex-col gap-2" role="alertdialog" :aria-label="t('account.messages.calls.incoming')">
      <div v-for="c in ringing" :key="c.callId" class="flex items-center gap-2.5 rounded-xl border border-default bg-default p-2.5 shadow-lg">
        <UAvatar :src="c.avatarUrl ?? undefined" :alt="c.name" size="md" />
        <div class="min-w-0 flex-1 leading-tight">
          <div class="truncate text-sm font-semibold text-highlighted">{{ c.name || t('account.messages.unnamed') }}</div>
          <div class="text-xs text-muted">
            {{ t(c.kind === 'group' ? 'account.messages.calls.incomingGroup' : c.media === 'video' ? 'account.messages.calls.incomingVideo' : 'account.messages.calls.incomingAudio') }}
          </div>
        </div>
        <UButton icon="i-lucide-phone-off" color="error" size="sm" square :aria-label="t('account.messages.calls.decline')" @click="decline(c)" />
        <UButton icon="i-lucide-phone" color="success" size="sm" square :aria-label="t('account.messages.calls.answer')" @click="answer(c, false)" />
        <UButton v-if="c.media === 'video'" icon="i-lucide-video" color="success" size="sm" square :aria-label="t('account.messages.calls.answerVideo')" @click="answer(c, true)" />
      </div>
    </div>

    <!-- The call -->
    <div v-if="panelOpen" class="fixed bottom-20 right-3 z-[70] w-[min(22rem,calc(100vw-1.5rem))] rounded-xl border border-default bg-default p-2.5 shadow-xl">
      <div class="mb-2 flex items-center justify-between gap-2 text-xs">
        <span class="font-semibold text-highlighted">
          {{ call.phase.value === 'ringing' ? t('account.messages.calls.ringing')
            : call.phase.value === 'connecting' ? t('account.messages.calls.connecting')
              : call.phase.value === 'ended' ? t('account.messages.calls.ended')
                : call.phase.value === 'error' ? t('account.messages.calls.errors.' + (call.error.value ?? 'failed'))
                  : elapsed }}
        </span>
        <UButton v-if="call.phase.value === 'ended' || call.phase.value === 'error'" size="xs" color="neutral" variant="ghost" icon="i-lucide-x" square :aria-label="t('account.messages.calls.close')" @click="call.dismiss()" />
      </div>

      <!-- Kwami is never silent about being here -->
      <div v-if="call.kwamiMode.value !== 'off'" class="mb-2 flex items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-[11px] text-primary" role="status">
        <UIcon name="i-lucide-bot" class="size-3.5" />
        {{ t('account.messages.calls.kwamiBanner.' + call.kwamiMode.value) }}
      </div>

      <div v-for="r in call.kwamiReplies.value" :key="r.id" class="mb-2 rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5 text-xs text-toned" role="status">
        <span class="font-semibold text-primary">{{ t('account.messages.calls.kwami') }}</span> · {{ t('account.messages.calls.kwamiPrivate') }}
        <p class="mt-0.5 whitespace-pre-wrap">{{ r.text }}</p>
      </div>

      <div v-if="call.phase.value === 'active' || call.phase.value === 'ringing' || call.phase.value === 'connecting'" class="grid gap-1.5" :class="call.tiles.value.length > 1 ? 'grid-cols-2' : 'grid-cols-1'">
        <AccountCallTileView
          v-for="tile in call.tiles.value"
          :key="tile.id"
          :tile="tile"
          :name="tile.local ? t('account.messages.calls.you') : nameOf(tile.id)"
          :avatar-url="call.people.value[tile.id]?.avatarUrl"
        />
      </div>
      <p v-if="call.error.value === 'mediaDenied' && call.phase.value === 'active'" class="mt-1 text-[11px] text-warning">{{ t('account.messages.calls.errors.mediaDenied') }}</p>

      <div v-if="call.phase.value === 'active' || call.phase.value === 'ringing'" class="mt-2 flex items-center justify-center gap-1.5">
        <UButton :icon="call.micOn.value ? 'i-lucide-mic' : 'i-lucide-mic-off'" :color="call.micOn.value ? 'neutral' : 'error'" variant="soft" square :aria-label="t('account.messages.calls.mic')" @click="call.toggleMic()" />
        <UButton :icon="call.cameraOn.value ? 'i-lucide-video' : 'i-lucide-video-off'" color="neutral" variant="soft" square :aria-label="t('account.messages.calls.camera')" @click="call.toggleCamera()" />
        <UButton icon="i-lucide-screen-share" :color="call.screenOn.value ? 'primary' : 'neutral'" variant="soft" square :aria-label="t('account.messages.calls.screen')" @click="call.toggleScreen()" />
        <UDropdownMenu :items="kwamiItems">
          <UButton icon="i-lucide-bot" :color="call.kwamiMode.value !== 'off' ? 'primary' : 'neutral'" variant="soft" square :aria-label="t('account.messages.calls.kwamiMenu')" />
        </UDropdownMenu>
        <UButton icon="i-lucide-phone-off" color="error" square :aria-label="t('account.messages.calls.hangup')" @click="call.hangup()" />
      </div>
    </div>
  </div>
</template>

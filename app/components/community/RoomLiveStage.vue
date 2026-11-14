<script setup lang="ts">
// A room's live session, at the top of its thread (the chat keeps flowing under it).
//
//   - the room is live and you aren't in it: a red bar, "Ana is live · Watch" (watching
//     is a click, which also lets the browser play the sound);
//   - watching: the screen fills the stage with the host's camera as a circle over it (the
//     camera alone fills it when there's no screen), LIVE + duration + viewers on top;
//   - hosting: the same picture from your own tracks, plus mic / camera / screen / End;
//   - after: "Live ended · 23:10", and for the host the recording on its way to the room.
//
// State is the useRoomLive singleton (one session per tab); this only renders it for ONE
// room. Leaving the thread stops watching; a host's broadcast goes on.
import type { RemoteTrack } from 'livekit-client'
import { notify } from '~/utils/notify'
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'
import { formatElapsed } from '~/capture/recorderLimits'
import { useRoomLive } from '~/composables/community/useRoomLive'

const props = defineProps<{
  room: ChatRoomSummary
  /** Who is live (the latest live message's sender), for the bar. */
  hostName?: string | null
}>()

const { t } = useI18n({ useScope: 'global' })
const live = useRoomLive()

const mine = computed(() => live.roomId.value === props.room.id)
const hosting = computed(() => mine.value && live.role.value === 'host')
const watching = computed(() => mine.value && live.role.value === 'viewer')
const active = computed(() => mine.value && ['starting', 'live', 'ending'].includes(live.phase.value))
const showEnded = computed(() => mine.value && live.phase.value === 'ended')
const showError = computed(() => mine.value && live.phase.value === 'error' && !!live.error.value)
const elsewhere = computed(() => live.hostElsewhere.value?.roomId === props.room.id)
const offerWatch = computed(() => !!props.room.liveStartedAt && !active.value && !showEnded.value && !elsewhere.value)
const visible = computed(() => active.value || showEnded.value || showError.value || elsewhere.value || offerWatch.value)

// ── The picture ─────────────────────────────────────────────────────────────────────────
const screenLocal = computed(() => (hosting.value ? live.local.value.screen : null))
const cameraLocal = computed(() => (hosting.value && !live.muted.value.camera ? live.local.value.camera : null))
const screenRemote = computed(() => (watching.value ? live.screenTrack.value?.track ?? null : null))
const cameraRemote = computed(() => (watching.value ? live.cameraTrack.value?.track ?? null : null))
const hasScreen = computed(() => !!(screenLocal.value || screenRemote.value))
const hasCamera = computed(() => !!(cameraLocal.value || cameraRemote.value))

// ── Clock ───────────────────────────────────────────────────────────────────────────────
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | null = null
watch(() => active.value && live.phase.value === 'live', (on) => {
  if (clock) clearInterval(clock)
  clock = on ? setInterval(() => { now.value = Date.now() }, 1000) : null
}, { immediate: true })
const elapsed = computed(() => formatElapsed(live.startedAt.value ? now.value - live.startedAt.value : 0))

// ── Actions ─────────────────────────────────────────────────────────────────────────────
const confirmingEnd = ref(false)

// ---- The stage (0211): hands, invitations, co-hosts, reactions ----------------------------
const REACTIONS = ['👍', '❤️', '😂', '🔥', '🎉', '👏'] as const
const myState = computed(() => live.myStage.value?.state ?? null)
const handsCount = computed(() => live.raisedHands.value.length)
const cohostTiles = computed(() => {
  const tiles: { key: string, remote: RemoteTrack | null, local: MediaStreamTrack | null }[] =
    live.cohostCameras.value.map((m) => ({ key: m.id, remote: m.track, local: null }))
  if (live.isCohost.value && live.local.value.camera) tiles.push({ key: 'me', remote: null, local: live.local.value.camera })
  return tiles
})
const stageItems = computed(() => {
  const who = (name: string | null) => name || t('community.post.unnamed')
  const groups = [
    live.raisedHands.value.map((e) => ({
      label: t('community.chat.live.stage.inviteOnStage', { name: who(e.name) }),
      icon: 'i-lucide-user-plus',
      onSelect: () => { void onInvite(e.profileId) }
    })),
    live.onStage.value.map((e) => ({
      label: t('community.chat.live.stage.removeFromStage', { name: who(e.name) }),
      icon: 'i-lucide-user-minus',
      onSelect: () => { void live.leaveStage(e.profileId) }
    }))
  ]
  return groups.filter((g) => g.length)
})

async function onInvite(profileId: string): Promise<void> {
  const { error } = await live.inviteToStage(profileId)
  if (error) notify({ level: 'error', title: t(`community.chat.live.stage.errors.${error}`) })
}

async function onHand(): Promise<void> {
  const { error } = await live.raiseHand(myState.value !== 'raised')
  if (error) notify({ level: 'error', title: t(`community.chat.live.stage.errors.${error}`) })
}
const stageEl = ref<HTMLElement | null>(null)

function onWatch(): void {
  void live.watch(props.room.id)
}

function onEnd(): void {
  if (!confirmingEnd.value) {
    confirmingEnd.value = true
    return
  }
  confirmingEnd.value = false
  void live.end()
}

function onFullscreen(): void {
  const node = stageEl.value
  if (!node) return
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  else void node.requestFullscreen?.().catch(() => {})
}

const uploadPercent = computed(() => {
  const r = live.recording.value
  return r.state === 'uploading' && r.bytes > 0 ? Math.floor((r.sent / r.bytes) * 100) : 0
})

const endedLabel = computed(() => {
  const ms = live.endedInfo.value?.durationMs ?? 0
  return live.role.value === 'host' || live.recording.value.state !== 'off'
    ? t('community.chat.live.stage.ended', { duration: formatElapsed(ms) })
    : t('community.chat.live.stage.endedViewer')
})

onBeforeUnmount(() => {
  if (clock) clearInterval(clock)
  // Watching is tied to the thread being open; a host keeps broadcasting.
  if (watching.value) live.leave()
})
</script>

<template>
  <div v-if="visible" class="relative z-[3] shrink-0 border-b border-default" data-testid="room-live-stage">
    <!-- The room is live: watch it. -->
    <div v-if="offerWatch" class="flex items-center gap-2 bg-red-500/10 px-3 py-2">
      <span class="live-pill"><span class="live-dot" />{{ t('community.chat.live.badge') }}</span>
      <p class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">
        {{ t('community.chat.live.stage.isLive', { name: hostName || t('community.chat.live.stage.someone') }) }}
      </p>
      <UButton size="xs" color="error" icon="i-lucide-play" data-testid="room-live-watch" @click="onWatch">
        {{ t('community.chat.live.stage.watch') }}
      </UButton>
    </div>

    <!-- Your own session, left open by another tab. -->
    <div v-else-if="elsewhere" class="flex items-center gap-2 bg-red-500/10 px-3 py-2">
      <span class="live-pill"><span class="live-dot" />{{ t('community.chat.live.badge') }}</span>
      <p class="min-w-0 flex-1 text-xs text-default">{{ t('community.chat.live.stage.hostElsewhere') }}</p>
      <UButton size="xs" color="error" variant="soft" @click="live.endElsewhere()">
        {{ t('community.chat.live.stage.endElsewhere') }}
      </UButton>
    </div>

    <!-- Live (or getting there). -->
    <div v-else-if="active" ref="stageEl" class="live-stage relative w-full overflow-hidden bg-black">
      <div class="relative aspect-video max-h-[44vh] w-full">
        <CommunityRoomLiveMedia
          v-if="hasScreen"
          :local="screenLocal"
          :remote="screenRemote"
          class="absolute inset-0"
        />
        <div
          v-if="hasCamera"
          class="overflow-hidden"
          :class="hasScreen ? 'live-pip absolute bottom-3 right-3 aspect-square w-[24%] rounded-full ring-2 ring-white/70 shadow-xl' : 'absolute inset-0'"
          data-testid="room-live-camera"
        >
          <CommunityRoomLiveMedia
            :local="cameraLocal"
            :remote="cameraRemote"
            :mirror="hosting"
            :fit="hasScreen ? 'cover' : 'contain'"
          />
        </div>
        <div v-if="!hasScreen && !hasCamera" class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/70">
          <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin" />
          <p class="text-xs">
            {{ live.phase.value === 'starting' ? (hosting ? t('community.chat.live.stage.starting') : t('community.chat.live.stage.joining'))
              : live.phase.value === 'ending' ? t('community.chat.live.stage.ending') : t('community.chat.live.stage.waiting') }}
          </p>
        </div>
        <!-- Viewers hear the host (and co-hosts) through these. -->
        <template v-if="watching || hosting">
          <CommunityRoomLiveMedia v-for="a in live.audioTracks.value" :key="a.id" kind="audio" :remote="a.track" />
        </template>

        <!-- Co-hosts on stage (0211): their cameras as tiles; a co-host sees their own. -->
        <div v-if="cohostTiles.length" class="absolute bottom-3 left-3 flex gap-1.5" data-testid="room-live-cohosts">
          <div v-for="tile in cohostTiles" :key="tile.key" class="aspect-square w-14 overflow-hidden rounded-full ring-2 ring-sky-300/70 shadow-lg">
            <CommunityRoomLiveMedia :remote="tile.remote" :local="tile.local" :mirror="!!tile.local" fit="cover" />
          </div>
        </div>

        <!-- Reactions float up the right edge. -->
        <div class="pointer-events-none absolute inset-y-0 right-1 w-14 overflow-hidden" aria-hidden="true">
          <span
            v-for="b in live.bursts.value"
            :key="b.id"
            class="live-burst"
            :style="{ '--x': `${(b.id * 37) % 60}%` }"
          >{{ b.emoji }}<sub v-if="b.count > 1" class="text-[10px]">×{{ b.count }}</sub></span>
        </div>

        <!-- Top: LIVE, clock, REC, viewers. -->
        <div class="pointer-events-none absolute inset-x-2 top-2 flex items-center gap-1.5">
          <span class="live-pill"><span class="live-dot" />{{ t('community.chat.live.badge') }}</span>
          <span v-if="live.phase.value === 'live'" class="live-chip tabular-nums">{{ elapsed }}</span>
          <span v-if="hosting && live.recording.value.state === 'recording'" class="live-chip text-red-300">
            <span class="size-1.5 rounded-full bg-red-400" />{{ t('community.chat.live.stage.rec') }}
          </span>
          <span class="ml-auto live-chip">
            <UIcon name="i-lucide-eye" class="size-3" />{{ live.viewers.value }}
          </span>
        </div>

        <!-- The browser held the sound until a click. -->
        <button
          v-if="watching && live.audioBlocked.value"
          type="button"
          class="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-medium text-white ring-1 ring-white/30"
          @click="live.startAudio()"
        >
          <UIcon name="i-lucide-volume-x" class="size-4" />{{ t('community.chat.live.stage.unmute') }}
        </button>
      </div>

      <!-- Controls. -->
      <div class="flex items-center gap-1 bg-black/85 px-2 py-1.5">
        <template v-if="hosting">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            class="text-white"
            :icon="live.local.value.mic && !live.muted.value.mic ? 'i-lucide-mic' : 'i-lucide-mic-off'"
            :aria-label="live.local.value.mic && !live.muted.value.mic ? t('community.chat.live.stage.micOn') : t('community.chat.live.stage.micOff')"
            :disabled="live.phase.value !== 'live'"
            @click="live.toggleMic()"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            class="text-white"
            :icon="live.local.value.camera && !live.muted.value.camera ? 'i-lucide-video' : 'i-lucide-video-off'"
            :aria-label="live.local.value.camera && !live.muted.value.camera ? t('community.chat.live.stage.cameraOn') : t('community.chat.live.stage.cameraOff')"
            :disabled="live.phase.value !== 'live'"
            @click="live.toggleCamera()"
          />
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            class="text-white"
            :icon="live.local.value.screen ? 'i-lucide-monitor-up' : 'i-lucide-monitor-off'"
            :aria-label="live.local.value.screen ? t('community.chat.live.stage.screenOn') : t('community.chat.live.stage.screenOff')"
            :disabled="live.phase.value !== 'live'"
            @click="live.toggleScreen()"
          />
          <UDropdownMenu v-if="stageItems.length" :items="stageItems" :content="{ align: 'start' }">
            <UButton size="xs" color="neutral" variant="ghost" class="text-white" icon="i-lucide-hand" data-testid="room-live-hands">
              {{ handsCount }}
            </UButton>
          </UDropdownMenu>
          <span class="flex-1" />
          <UButton
            v-if="confirmingEnd"
            size="xs"
            color="neutral"
            variant="ghost"
            class="text-white/80"
            @click="confirmingEnd = false"
          >
            {{ t('community.chat.live.setup.cancel') }}
          </UButton>
          <UButton
            size="xs"
            color="error"
            :loading="live.phase.value === 'ending'"
            :disabled="live.phase.value !== 'live'"
            data-testid="room-live-end"
            @click="onEnd"
          >
            {{ confirmingEnd ? t('community.chat.live.stage.endYes') : t('community.chat.live.stage.end') }}
          </UButton>
        </template>
        <template v-else>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            class="text-white"
            icon="i-lucide-maximize"
            :aria-label="t('community.chat.live.stage.fullscreen')"
            @click="onFullscreen"
          />
          <template v-if="live.phase.value === 'live'">
            <button
              v-for="emoji in REACTIONS"
              :key="emoji"
              type="button"
              class="rounded-full px-1 text-base leading-6 transition hover:scale-110 active:scale-95"
              :aria-label="t('community.chat.live.stage.react', { emoji })"
              @click="live.sendReaction(emoji)"
            >{{ emoji }}</button>
            <UButton
              v-if="live.isCohost.value"
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-lucide-user-minus"
              @click="live.leaveStage()"
            >
              {{ t('community.chat.live.stage.stepDown') }}
            </UButton>
            <UButton
              v-else-if="myState !== 'invited' && myState !== 'removed'"
              size="xs"
              color="neutral"
              :variant="myState === 'raised' ? 'solid' : 'ghost'"
              class="text-white"
              icon="i-lucide-hand"
              :aria-pressed="myState === 'raised'"
              :aria-label="myState === 'raised' ? t('community.chat.live.stage.lowerHand') : t('community.chat.live.stage.raiseHand')"
              data-testid="room-live-raise-hand"
              @click="onHand"
            />
          </template>
          <span class="flex-1" />
          <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-log-out" data-testid="room-live-leave" @click="live.leave()">
            {{ t('community.chat.live.stage.leave') }}
          </UButton>
        </template>
      </div>
      <p v-if="confirmingEnd" class="bg-black/85 px-3 pb-2 text-[11px] text-white/80">{{ t('community.chat.live.stage.endConfirm') }}</p>
      <!-- Invited on stage: join (camera and mic) or not. -->
      <div v-if="watching && myState === 'invited'" class="flex items-center gap-2 bg-sky-500/20 px-3 py-1.5 text-xs text-white" data-testid="room-live-invited">
        <UIcon name="i-lucide-mic" class="size-3.5" />
        <span class="min-w-0 flex-1">{{ t('community.chat.live.stage.invitedOnStage') }}</span>
        <UButton size="xs" color="neutral" variant="ghost" class="text-white/80" @click="live.answerStage(false)">{{ t('community.chat.live.stage.decline') }}</UButton>
        <UButton size="xs" color="primary" data-testid="room-live-join-stage" @click="live.answerStage(true)">{{ t('community.chat.live.stage.joinStage') }}</UButton>
      </div>
      <p v-if="hosting && live.notice.value" class="bg-black/85 px-3 pb-2 text-[11px] text-amber-300">
        {{ t(`community.chat.live.notices.${live.notice.value}`) }}
      </p>
    </div>

    <!-- After. -->
    <div v-else-if="showEnded" class="flex flex-wrap items-center gap-2 bg-elevated/60 px-3 py-2 text-xs" data-testid="room-live-ended">
      <UIcon name="i-lucide-radio" class="size-4 text-dimmed" />
      <span class="font-medium text-highlighted">{{ endedLabel }}</span>
      <span v-if="live.error.value" class="text-warning">· {{ t(`community.chat.live.errors.${live.error.value}`) }}</span>
      <template v-if="live.recording.value.state === 'uploading'">
        <span class="flex items-center gap-1 text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />{{ t('community.chat.live.stage.recordingUploading') }}
          <span class="tabular-nums">{{ uploadPercent }}%</span>
        </span>
      </template>
      <span v-else-if="live.recording.value.state === 'posted'" class="text-success">{{ t('community.chat.live.stage.recordingPosted') }}</span>
      <template v-else-if="live.recording.value.state === 'failed'">
        <span class="text-warning">{{ t('community.chat.live.stage.recordingFailed') }}</span>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-download"
          :href="live.recording.value.blobUrl"
          :download="live.recording.value.fileName"
        >
          {{ t('community.chat.live.stage.download') }}
        </UButton>
      </template>
      <span class="flex-1" />
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="live.recording.value.state === 'uploading'"
        @click="live.dismiss()"
      >
        {{ t('community.chat.live.stage.dismiss') }}
      </UButton>
    </div>

    <!-- Couldn't start / join. -->
    <div v-else-if="showError" class="flex items-center gap-2 bg-warning/10 px-3 py-2 text-xs" role="alert">
      <UIcon name="i-lucide-triangle-alert" class="size-4 text-warning" />
      <span class="min-w-0 flex-1 text-default">{{ t(`community.chat.live.errors.${live.error.value}`) }}</span>
      <UButton size="xs" color="neutral" variant="ghost" @click="live.dismiss()">
        {{ t('community.chat.live.stage.dismiss') }}
      </UButton>
    </div>
  </div>
</template>

<style scoped>
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  background: rgb(220 38 38);
  color: white;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1rem;
}
.live-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 9999px;
  background: white;
  animation: live-blink 1.4s ease-in-out infinite;
}
.live-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.125rem 0.45rem;
  border-radius: 9999px;
  background: rgb(0 0 0 / 0.55);
  color: rgb(255 255 255 / 0.9);
  font-size: 10px;
  font-weight: 600;
  line-height: 1rem;
}
.live-stage:fullscreen .aspect-video {
  max-height: none;
  height: calc(100% - 2.5rem);
  aspect-ratio: auto;
}
.live-burst {
  position: absolute;
  bottom: 0;
  left: var(--x);
  font-size: 1.4rem;
  animation: live-float 2.5s ease-out forwards;
}
@keyframes live-float {
  0% { transform: translateY(0) scale(0.6); opacity: 0; }
  12% { opacity: 1; transform: translateY(-12%) scale(1); }
  100% { transform: translateY(-420%) scale(1.15); opacity: 0; }
}
@keyframes live-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
@media (prefers-reduced-motion: reduce) {
  .live-dot,
  .live-burst {
    animation: none;
  }
}
</style>

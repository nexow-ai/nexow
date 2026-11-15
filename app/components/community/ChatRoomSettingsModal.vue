<script setup lang="ts">
// Room settings, for its moderators (owner and moderators; official accounts in Main):
//   - slow mode (one message per window for everyone but moderators);
//   - open reports — what was reported and why, never by whom — with Delete / Dismiss;
//   - who's muted or banned, with Unmute / Lift ban;
//   - the recent moderation log.
import { notify } from '~/utils/notify'
import type { ChatRoomSummary } from '~/composables/community/useChatRooms'
import { SLOW_MODE_STEPS, useChatRoomModeration } from '~/composables/community/useChatRoomModeration'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { ROOM_CATEGORIES, ROOM_CATEGORY_ICONS } from '~/community/roomCategories'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { roomPreviewKey } from '~/utils/community/roomPreview'
import type { Database } from '~/types/database.types'

const props = defineProps<{ room: ChatRoomSummary }>()
const emit = defineEmits<{ deleteMessage: [messageId: string] }>()
const open = defineModel<boolean>('open', { default: false })

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })
const supabase = useSupabaseClient<Database>()
const moderation = useChatRoomModeration(props.room.id)
const slow = ref(props.room.slowModeSeconds)
const { setRoomCategory } = useChatRooms()
// The owner says what the room is about (0210); moderators see it.
const categoryItems = computed(() => [
  { label: t('community.chat.categories.none'), value: null as string | null },
  ...ROOM_CATEGORIES.map((c) => ({ label: t(`community.chat.categories.${c}`), value: c as string | null, icon: ROOM_CATEGORY_ICONS[c] }))
])
async function onCategory(next: string | null): Promise<void> {
  const { error } = await setRoomCategory(props.room.id, next)
  if (error) notify({ level: 'error', title: t('community.chat.mod.errors.failed') })
}
const snippets = ref(new Map<string, string>())

watch(() => props.room.slowModeSeconds, (s) => { slow.value = s })

async function refresh(): Promise<void> {
  await Promise.all([moderation.loadReports(), moderation.loadRestrictions(), moderation.loadLog()])
  const ids = moderation.reports.value.map((r) => r.messageId).filter((id): id is string => !!id)
  if (!ids.length) return
  const { data } = await supabase.from('chat_room_messages').select('id, kind, body, deleted_at').in('id', ids)
  const next = new Map<string, string>()
  for (const m of data ?? []) {
    if (m.deleted_at) next.set(m.id, t('community.chat.thread.deleted'))
    else next.set(m.id, m.body ?? (roomPreviewKey(`[${m.kind}]`) ? t(roomPreviewKey(`[${m.kind}]`)!) : ''))
  }
  snippets.value = next
}

watch(open, (isOpen) => { if (isOpen) void refresh() }, { immediate: true })

function slowLabel(seconds: number): string {
  if (seconds === 0) return t('community.chat.mod.slowOff')
  if (seconds < 60) return t('community.chat.mod.seconds', { n: seconds })
  if (seconds < 3600) return t('community.chat.mod.minutes', { n: seconds / 60 })
  return t('community.chat.mod.forHours', { n: seconds / 3600 })
}
const slowItems = computed(() => SLOW_MODE_STEPS.map((s) => ({ label: slowLabel(s), value: s as number })))

async function onSlow(seconds: number): Promise<void> {
  const before = slow.value
  slow.value = seconds
  const { error } = await moderation.setSlowMode(seconds)
  if (error) {
    slow.value = before
    notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  }
}

async function onDismiss(messageId: string | null): Promise<void> {
  const { error } = await moderation.dismissReports(messageId)
  if (error) notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  await refresh()
}

function onDelete(messageId: string): void {
  emit('deleteMessage', messageId)
  window.setTimeout(() => void refresh(), 400)
}

async function lift(kind: 'ban' | 'mute', profileId: string): Promise<void> {
  const { error } = kind === 'ban' ? await moderation.unban(profileId) : await moderation.unmute(profileId)
  if (error) notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  await refresh()
}

function who(p: { display_name: string | null, username: string | null } | null): string {
  return p?.display_name || p?.username || t('community.post.unnamed')
}
</script>

<template>
  <UiModal v-model:open="open" :title="t('community.chat.mod.settings')" :ui="{ content: 'max-w-lg' }">
    <template #body>
      <div class="flex flex-col gap-5" data-testid="room-settings">
        <section class="flex items-center gap-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-highlighted">{{ t('community.chat.mod.slowMode') }}</p>
            <p class="text-xs text-muted">{{ t('community.chat.mod.slowModeHint') }}</p>
          </div>
          <USelect
            :model-value="slow"
            :items="slowItems"
            size="sm"
            class="w-32"
            data-testid="room-slow-mode"
            @update:model-value="(v: number) => onSlow(Number(v))"
          />
        </section>

        <section v-if="room.viewerRole === 'owner'" class="flex items-center gap-3">
          <p class="min-w-0 flex-1 text-sm font-medium text-highlighted">{{ t('community.chat.categories.title') }}</p>
          <USelect
            :model-value="room.category"
            :items="categoryItems"
            size="sm"
            class="w-40"
            :placeholder="t('community.chat.categories.pick')"
            @update:model-value="(v: string | null) => onCategory(v)"
          />
        </section>

        <section class="flex flex-col gap-1.5">
          <p class="text-sm font-medium text-highlighted">{{ t('community.chat.mod.reports') }}</p>
          <p v-if="!moderation.reports.value.length" class="text-xs text-dimmed">{{ t('community.chat.mod.noReports') }}</p>
          <div
            v-for="r in moderation.reports.value"
            :key="r.messageId ?? 'room'"
            class="flex items-center gap-2 rounded-lg bg-elevated/50 px-2.5 py-2"
            data-testid="room-report"
          >
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs text-default">
                {{ r.messageId ? (snippets.get(r.messageId) || '…') : t('community.chat.mod.reportedRoom') }}
              </p>
              <p class="text-[11px] text-dimmed">
                {{ t('community.chat.mod.reportCount', { n: r.count }) }} ·
                {{ r.reasons.map((x) => t(`community.report.reasons.${x}`)).join(', ') }} ·
                {{ relativeTime(r.lastReportedAt) }}
              </p>
            </div>
            <UButton v-if="r.messageId" size="xs" color="error" variant="soft" @click="onDelete(r.messageId)">
              {{ t('community.chat.mod.deleteReported') }}
            </UButton>
            <UButton size="xs" color="neutral" variant="ghost" @click="onDismiss(r.messageId)">
              {{ t('community.chat.mod.dismiss') }}
            </UButton>
          </div>
        </section>

        <section class="flex flex-col gap-1.5">
          <p class="text-sm font-medium text-highlighted">{{ t('community.chat.mod.restricted') }}</p>
          <p v-if="!moderation.bans.value.length && !moderation.mutes.value.length" class="text-xs text-dimmed">
            {{ t('community.chat.mod.noRestrictions') }}
          </p>
          <div
            v-for="r in [...moderation.bans.value, ...moderation.mutes.value]"
            :key="`${r.kind}-${r.profileId}`"
            class="flex items-center gap-2 px-1"
          >
            <UAvatar :src="r.profile?.avatar_url ?? undefined" :alt="who(r.profile)" size="2xs" />
            <span class="min-w-0 flex-1 truncate text-sm text-default">{{ who(r.profile) }}</span>
            <UBadge :color="r.kind === 'ban' ? 'error' : 'warning'" variant="subtle" size="sm">
              {{ r.kind === 'ban' ? t('community.chat.mod.bannedBadge') : t('community.chat.mod.mutedBadge') }}
            </UBadge>
            <UButton size="xs" color="neutral" variant="ghost" @click="lift(r.kind, r.profileId)">
              {{ r.kind === 'ban' ? t('community.chat.mod.unban') : t('community.chat.mod.unmute') }}
            </UButton>
          </div>
        </section>

        <section class="flex flex-col gap-1">
          <p class="text-sm font-medium text-highlighted">{{ t('community.chat.mod.log') }}</p>
          <p v-if="!moderation.log.value.length" class="text-xs text-dimmed">{{ t('community.chat.mod.noLog') }}</p>
          <p v-for="entry in moderation.log.value" :key="entry.id" class="text-xs text-muted" data-testid="room-log-entry">
            <span class="font-medium text-default">{{ who(entry.actor) }}</span>
            {{ t(`community.chat.mod.logActions.${entry.action}`, { target: who(entry.target) }) }}
            <span class="text-dimmed">· {{ relativeTime(entry.createdAt) }}</span>
          </p>
        </section>
      </div>
    </template>
  </UiModal>
</template>

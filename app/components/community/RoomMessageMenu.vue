<script setup lang="ts">
// The "⋯" on a room message (hover / focus): what the viewer may do with it.
//   - its sender: delete;
//   - a moderator (the room's owner or moderators; official accounts in Main): delete, pin or
//     unpin, mute the author for a while, ban them (not in Main);
//   - anyone else: report it.
// And for everyone who can talk here: react, reply — and edit their own text for 15 minutes.
// The server re-checks every action (0208's outranking rule), so a moderator who can't act on
// this author — another moderator, the owner — just gets a "not allowed" back.
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'
import { MUTE_STEPS, ROOM_REPORT_REASONS, type RoomReportReason } from '~/composables/community/useChatRoomModeration'
import { QUICK_REACTIONS } from '~/utils/community/chatEmoji'

const props = defineProps<{
  message: ChatRoomMessage
  mine: boolean
  canModerate: boolean
  isMain: boolean
  /** Moderation is available on this database (0208 applied). */
  moderation: boolean
  /** Conversation features are available (0209 applied) and the viewer may talk here. */
  conversation?: boolean
  /** Their own text message, still inside the edit window. */
  editable?: boolean
}>()

const emit = defineEmits<{
  delete: []
  pin: [pinned: boolean]
  report: [reason: RoomReportReason]
  mute: [minutes: number | null]
  ban: []
  reply: []
  edit: []
  react: [emoji: string]
}>()

const { t } = useI18n({ useScope: 'global' })

function muteLabel(minutes: number | null): string {
  if (minutes === null) return t('community.chat.mod.muteUntilLifted')
  if (minutes < 60) return t('community.chat.mod.forMinutes', { n: minutes })
  if (minutes < 1440) return t('community.chat.mod.forHours', { n: minutes / 60 })
  return t('community.chat.mod.forDays', { n: minutes / 1440 })
}

const items = computed(() => {
  const groups: { label: string, icon: string, color?: 'error', onSelect?: () => void, children?: { label: string, onSelect: () => void }[] }[][] = []
  const mod = props.moderation && props.canModerate && !props.mine
  if (props.conversation && props.message.kind !== 'live') {
    const talk: typeof groups[number] = [
      { label: t('community.chat.react.react'), icon: 'i-lucide-smile-plus', children: QUICK_REACTIONS.map((emoji) => ({ label: emoji, onSelect: () => emit('react', emoji) })) },
      { label: t('community.chat.react.reply'), icon: 'i-lucide-reply', onSelect: () => emit('reply') }
    ]
    if (props.mine && props.editable) talk.push({ label: t('community.chat.react.edit'), icon: 'i-lucide-pencil', onSelect: () => emit('edit') })
    groups.push(talk)
  }
  const main: typeof groups[number] = []
  if (props.moderation && props.canModerate && props.message.kind !== 'live') {
    main.push(props.message.pinnedAt
      ? { label: t('community.chat.mod.unpin'), icon: 'i-lucide-pin-off', onSelect: () => emit('pin', false) }
      : { label: t('community.chat.mod.pin'), icon: 'i-lucide-pin', onSelect: () => emit('pin', true) })
  }
  if (!props.mine && props.moderation) {
    main.push({
      label: t('community.chat.mod.report'),
      icon: 'i-lucide-flag',
      children: ROOM_REPORT_REASONS.map((reason) => ({
        label: t(`community.report.reasons.${reason}`),
        onSelect: () => emit('report', reason)
      }))
    })
  }
  if (main.length) groups.push(main)
  if (mod) {
    const actions: typeof groups[number] = [{
      label: t('community.chat.mod.muteAuthor'),
      icon: 'i-lucide-volume-x',
      children: MUTE_STEPS.map((minutes) => ({ label: muteLabel(minutes), onSelect: () => emit('mute', minutes) }))
    }]
    if (!props.isMain) actions.push({ label: t('community.chat.mod.banAuthor'), icon: 'i-lucide-ban', color: 'error', onSelect: () => emit('ban') })
    groups.push(actions)
  }
  if (props.mine || (props.canModerate && props.moderation)) {
    groups.push([{ label: t('community.chat.thread.deleteMessage'), icon: 'i-lucide-trash-2', color: 'error', onSelect: () => emit('delete') }])
  }
  return groups
})
</script>

<template>
  <UDropdownMenu v-if="items.length" :items="items" :content="{ align: mine ? 'end' : 'start' }">
    <button
      type="button"
      class="flex size-5 items-center justify-center rounded-full bg-default/80 text-dimmed opacity-0 shadow-sm ring-1 ring-default transition hover:text-highlighted focus:opacity-100 group-hover/msg:opacity-100"
      :aria-label="t('community.chat.mod.messageActions')"
      data-testid="room-message-menu"
    >
      <UIcon name="i-lucide-ellipsis" class="size-3.5" />
    </button>
  </UDropdownMenu>
</template>

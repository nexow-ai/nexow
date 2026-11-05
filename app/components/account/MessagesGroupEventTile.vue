<script setup lang="ts">
// One date on a group's calendar: a bar in its creator's colour, the name,
// when, the note, who added it and how many are in. The creator's own dates
// open the editor; everyone else's offer "I'm in".
import type { CommentAuthor } from '~/types/profileFeed'
import type { GroupEvent } from '~/utils/community/groupEvents'

defineProps<{
  event: GroupEvent
  when: string
  creatorLine: string
  creator: CommentAuthor | null
  color: string
  mine: boolean
  going: boolean
  focused?: boolean
}>()
const emit = defineEmits<{ edit: [], attend: [] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div
    class="flex overflow-hidden rounded-xl border bg-elevated/60"
    :class="focused ? 'border-primary ring-1 ring-primary' : 'border-default'"
    :data-testid="`calendar-event-${event.id}`"
  >
    <span class="w-1 shrink-0" :style="{ background: color }" />
    <div class="min-w-0 flex-1 px-3 py-2.5">
      <component
        :is="mine ? 'button' : 'div'"
        :type="mine ? 'button' : undefined"
        class="flex w-full items-start gap-1.5 text-left"
        :aria-label="mine ? `${event.title}. ${t('community.groups.calendar.edit')}` : undefined"
        @click="mine && emit('edit')"
      >
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-semibold text-highlighted">{{ event.title }}</span>
          <span class="block text-xs text-toned">{{ when }}</span>
        </span>
        <UIcon v-if="mine" name="i-lucide-pencil" class="mt-0.5 size-3.5 shrink-0 text-muted" />
      </component>
      <p v-if="event.note" class="mt-1.5 whitespace-pre-wrap text-xs text-default">{{ event.note }}</p>
      <div class="mt-2 flex items-center gap-1.5">
        <UAvatar :src="creator?.avatar_url ?? undefined" :alt="creator?.display_name || creator?.username || ''" size="3xs" />
        <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ creatorLine }}</span>
        <UButton
          v-if="!mine"
          :icon="going ? 'i-lucide-check' : 'i-lucide-plus'"
          :color="going ? 'primary' : 'neutral'"
          :variant="going ? 'solid' : 'soft'"
          size="xs"
          :label="t('community.groups.calendar.imIn')"
          :aria-pressed="going"
          :data-testid="`calendar-attend-${event.id}`"
          @click="emit('attend')"
        />
      </div>
    </div>
  </div>
</template>

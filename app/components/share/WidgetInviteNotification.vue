<script setup lang="ts">
// One invitation in the notifications inbox: who sent it (avatar + name), which
// widget (picture + title), the sentence that says so, and the answers right
// there — Add to my screen / Open / Decline — with the outcome left on the row
// once given. Same state as the card in the message (useWidgetInviteCard).
//
// There is no `profile_notifications` row behind this: the inbox lists the
// viewer's pending `widget_direct_shares` (see useWidgetShareInvites).
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const props = defineProps<{
  shareId: string
  /** Landed from the arrival toast: drawn with a ring so the eye finds it. */
  highlighted?: boolean
}>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const store = useWidgetShareInvites()
const { openCommunityProfile } = useCommunity()
const card = useWidgetInviteCard(() => props.shareId)
const { invite, status, actions, busy, opening, title, senderName, statusText, previewPath } = card

const unseen = computed(() => status.value === 'pending' && !store.seenIds.value.includes(props.shareId))
const answered = computed(() => status.value !== 'pending' && status.value !== 'loading')

function openSender() {
  card.markSeen()
  openCommunityProfile(invite.value?.sender?.username)
}

async function onAdd() {
  await card.add()
  // The widget is now on the canvas behind the popup: get out of its way.
  if (status.value === 'added') emit('close')
}

function onPreview() {
  card.markSeen()
  emit('close')
}
</script>

<template>
  <li
    class="group/notif flex items-start gap-2 border-b border-default px-3 py-2.5 transition-colors"
    :class="[unseen ? 'bg-primary/5' : '', highlighted ? 'ring-2 ring-inset ring-primary/50' : '']"
    data-testid="widget-invite-notification"
    :data-status="status"
  >
    <button
      type="button"
      class="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :aria-label="senderName"
      @click="openSender"
    >
      <span class="relative block rounded-full">
        <UAvatar :src="invite?.sender?.avatar_url ?? undefined" :alt="senderName" size="sm" />
        <span class="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-default">
          <UIcon name="i-lucide-box" class="size-3 text-muted" />
        </span>
      </span>
    </button>

    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <i18n-t
        keypath="community.widgetInvite.sentence"
        tag="p"
        scope="global"
        class="text-xs leading-5 text-default"
        data-testid="widget-invite-sentence"
      >
        <template #name>
          <button
            type="button"
            class="font-medium text-highlighted hover:underline focus:outline-none"
            @click="openSender"
          >{{ senderName }}</button>
        </template>
        <template #widget>
          <span class="font-medium text-highlighted">{{ title }}</span>
        </template>
      </i18n-t>

      <div class="flex items-center gap-2.5 rounded-lg border border-default bg-elevated/40 px-2 py-1.5">
        <ShareWidgetInviteThumb :url="invite?.iconUrl ?? null" />
        <span class="flex min-w-0 flex-col">
          <span class="truncate text-[13px] font-semibold text-highlighted">{{ title }}</span>
          <span
            class="truncate text-[11px]"
            :class="status === 'added' ? 'font-medium text-success' : 'text-muted'"
            data-testid="widget-invite-status"
          >{{ statusText }}</span>
        </span>
      </div>

      <div v-if="actions.length" class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-if="actions.includes('add')"
          icon="i-lucide-plus"
          color="primary"
          size="xs"
          :loading="busy === 'adding' || opening"
          :disabled="!!busy || opening"
          data-testid="widget-invite-add"
          @click="onAdd"
        >
          {{ t('community.widgetInvite.add') }}
        </UButton>
        <UButton
          v-if="actions.includes('open')"
          icon="i-lucide-play"
          color="primary"
          variant="soft"
          size="xs"
          :loading="busy === 'adding' || opening"
          :disabled="!!busy || opening"
          data-testid="widget-invite-open"
          @click="onAdd"
        >
          {{ t('community.widgetInvite.open') }}
        </UButton>
        <UButton
          v-if="actions.includes('preview')"
          :to="previewPath"
          icon="i-lucide-eye"
          color="neutral"
          variant="soft"
          size="xs"
          data-testid="widget-invite-preview"
          @click="onPreview"
        >
          {{ t('community.widgetInvite.preview') }}
        </UButton>
        <UButton
          v-if="actions.includes('decline')"
          color="neutral"
          variant="ghost"
          size="xs"
          :loading="busy === 'declining'"
          :disabled="!!busy || opening"
          data-testid="widget-invite-decline"
          @click="card.decline()"
        >
          {{ t('community.widgetInvite.decline') }}
        </UButton>
      </div>
    </div>

    <span v-if="invite" class="shrink-0 pt-0.5 text-[10px] text-dimmed">{{ relativeTime(invite.createdAt) }}</span>
    <span v-if="unseen" class="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
    <UButton
      v-if="answered"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      size="3xs"
      square
      class="shrink-0 opacity-0 transition-opacity group-hover/notif:opacity-100 focus-visible:opacity-100"
      :aria-label="t('community.notifications.delete')"
      data-testid="widget-invite-dismiss"
      @click="store.dismiss(shareId)"
    />
  </li>
</template>

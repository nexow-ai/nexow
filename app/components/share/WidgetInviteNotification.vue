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

/** Under the widget's name while the invite is open: what adding it does. The
 *  sender is already named in the sentence above, so the message card's
 *  "Sent privately by X" would only repeat it. */
const rowStatus = computed(() =>
  status.value === 'pending' ? t('community.widgetInvite.pendingHint') : statusText.value
)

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
    class="group/notif flex items-start gap-3 border-b border-default px-4 py-3 transition-colors last:border-b-0"
    :class="[unseen ? 'bg-primary/5' : '', highlighted ? 'ring-2 ring-inset ring-primary/50' : '']"
    data-testid="widget-invite-notification"
    :data-status="status"
  >
    <!-- One line says who sent what; the card under it IS the widget, with its
         answers beside it. The sender used to be named twice and the widget three
         times (sentence, card title, card subtitle). -->
    <button
      type="button"
      class="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :aria-label="senderName"
      @click="openSender"
    >
      <UAvatar :src="invite?.sender?.avatar_url ?? undefined" :alt="senderName" size="md" />
    </button>

    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <div class="flex items-baseline gap-2">
        <i18n-t
          keypath="community.widgetInvite.sentence"
          tag="p"
          scope="global"
          class="min-w-0 flex-1 text-sm leading-5 text-default"
          data-testid="widget-invite-sentence"
        >
          <template #name>
            <button
              type="button"
              class="font-semibold text-highlighted hover:underline focus:outline-none"
              @click="openSender"
            >{{ senderName }}</button>
          </template>
        </i18n-t>
        <span v-if="invite" class="shrink-0 text-xs text-dimmed">{{ relativeTime(invite.createdAt) }}</span>
        <span v-if="unseen" class="size-2 shrink-0 self-center rounded-full bg-primary" />
        <UButton
          v-if="answered"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          class="shrink-0 self-center opacity-0 transition-opacity group-hover/notif:opacity-100 focus-visible:opacity-100"
          :aria-label="t('community.notifications.delete')"
          data-testid="widget-invite-dismiss"
          @click="store.dismiss(shareId)"
        />
      </div>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-default bg-elevated/40 p-2">
        <ShareWidgetInviteThumb :url="invite?.iconUrl ?? null" />
        <span class="flex min-w-0 flex-1 basis-40 flex-col">
          <span class="truncate text-sm font-semibold text-highlighted">{{ title }}</span>
          <span
            class="truncate text-xs"
            :class="status === 'added' ? 'font-medium text-success' : 'text-muted'"
            data-testid="widget-invite-status"
          >{{ rowStatus }}</span>
        </span>

        <div v-if="actions.length" class="flex shrink-0 items-center gap-1">
          <UButton
            v-if="actions.includes('decline')"
            color="neutral"
            variant="ghost"
            size="sm"
            :loading="busy === 'declining'"
            :disabled="!!busy || opening"
            data-testid="widget-invite-decline"
            @click="card.decline()"
          >
            {{ t('community.widgetInvite.decline') }}
          </UButton>
          <UButton
            v-if="actions.includes('preview')"
            :to="previewPath"
            icon="i-lucide-eye"
            color="neutral"
            variant="outline"
            size="sm"
            data-testid="widget-invite-preview"
            @click="onPreview"
          >
            {{ t('community.widgetInvite.preview') }}
          </UButton>
          <UButton
            v-if="actions.includes('add')"
            icon="i-lucide-plus"
            color="primary"
            size="sm"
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
            size="sm"
            :loading="busy === 'adding' || opening"
            :disabled="!!busy || opening"
            data-testid="widget-invite-open"
            @click="onAdd"
          >
            {{ t('community.widgetInvite.open') }}
          </UButton>
        </div>
      </div>
    </div>
  </li>
</template>

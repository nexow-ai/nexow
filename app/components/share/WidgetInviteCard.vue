<script setup lang="ts">
// A widget sent privately, inside the message that carried its link: picture,
// title, who it is from, where it stands (added / declined / no longer
// available), and the answers themselves — so the recipient never has to leave
// the thread to add it. Same state as the notification row (useWidgetInviteCard).
//
// The sender's side stays one tap target that opens what they sent (/ws/<id>),
// with the recipient's answer on it.
const props = defineProps<{
  shareId: string
  /** The title the message itself carries — shown until the share is read, and
   *  when it can no longer be. */
  title?: string | null
  /** The viewer's own message: painted over the coloured bubble. */
  mine?: boolean
}>()

// The card grows once the share is read (the actions row): the thread re-runs
// its follow() on this, as it does for a late image.
const emit = defineEmits<{ resize: [] }>()

const { t } = useI18n({ useScope: 'global' })
const card = useWidgetInviteCard(() => props.shareId, () => props.title)
const { invite, status, role, actions, busy, opening, title: cardTitle, statusText, previewPath } = card

watch([status, role], () => { void nextTick(() => emit('resize')) }, { flush: 'post' })

const statusIcon = computed(() => {
  switch (status.value) {
    case 'added': return 'i-lucide-circle-check'
    case 'declined': return 'i-lucide-circle-slash'
    case 'unavailable': return 'i-lucide-package-x'
    case 'error': return 'i-lucide-triangle-alert'
    default: return role.value === 'sender' ? 'i-lucide-send' : 'i-lucide-lock'
  }
})

/** One link, no buttons: the sender's card, and any card not (yet) known to be
 *  an invitation the viewer can answer but still worth opening. */
const asLink = computed(() =>
  role.value !== 'recipient' && status.value !== 'unavailable' && status.value !== 'declined')
const tone = computed(() => props.mine ? 'bg-white/15' : 'bg-primary/10')
const label = computed(() => `${cardTitle.value}. ${statusText.value}`)
</script>

<template>
  <NuxtLink
    v-if="asLink"
    :to="previewPath"
    class="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 transition"
    :class="[tone, mine ? 'hover:bg-white/25' : 'hover:bg-primary/15']"
    :aria-label="label"
    data-testid="widget-share-card"
    :data-status="status"
  >
    <ShareWidgetInviteThumb :url="invite?.iconUrl ?? null" :on-color="mine" />
    <span class="flex min-w-0 flex-col">
      <span class="truncate text-[13px] font-semibold">{{ cardTitle }}</span>
      <span class="flex items-center gap-1 text-[11px] opacity-80">
        <UIcon :name="statusIcon" class="size-3 shrink-0" />
        <span class="truncate">{{ statusText }}</span>
      </span>
    </span>
    <UIcon name="i-lucide-chevron-right" class="ml-auto size-4 shrink-0" />
  </NuxtLink>

  <div
    v-else
    class="flex min-w-52 flex-col gap-2 rounded-lg px-2.5 py-2"
    :class="tone"
    role="group"
    :aria-label="label"
    data-testid="widget-share-card"
    :data-status="status"
  >
    <div class="flex items-center gap-2.5">
      <ShareWidgetInviteThumb :url="invite?.iconUrl ?? null" :on-color="mine" />
      <span class="flex min-w-0 flex-col">
        <span class="truncate text-[13px] font-semibold">{{ cardTitle }}</span>
        <span
          class="flex items-center gap-1 text-[11px]"
          :class="status === 'added' ? 'font-medium text-success' : 'opacity-80'"
          data-testid="widget-invite-status"
        >
          <UIcon :name="statusIcon" class="size-3 shrink-0" />
          <span class="truncate">{{ statusText }}</span>
        </span>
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
        @click="card.add()"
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
        @click="card.add()"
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
        @click="card.markSeen()"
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
</template>

<script setup lang="ts">
// One person who made something: their picture, their handle as a link to their
// public profile, and the one action that is actually open to you with them.
//
// Attribution without a way to reach the person is a dead end — you can see that
// @alice wrote the widget you are running and do nothing about it. The action here is
// deliberately singular and rule-driven rather than a menu:
//
//   yourself        → nothing (a "message yourself" button is noise)
//   follows you     → Message, because the server will actually deliver it
//   already asked   → a pending marker, because asking twice is not an action
//   anyone else     → Connect, the only opener that exists
//
// Nothing here fabricates a person: an author with no recorded id (a commit made
// signed-out or in privacy mode) renders as a plain handle with no actions, because
// there is nobody to open a conversation with.
import { useAuthorDirectory } from '~/composables/community/useAuthorDirectory'

const props = withDefaults(
  defineProps<{
    /** The account recorded on the commit. Absent for unattributed work. */
    authorId?: string
    /** The handle AS RECORDED at commit time — the fallback when the profile can't be
     *  resolved, and the reason a deleted account still shows who wrote something. */
    authorUsername?: string | null
    /** Commits by this person, shown as a count when > 1. */
    count?: number
    /** Compact form for dense lists (the version rail's head card). */
    dense?: boolean
  }>(),
  { authorId: undefined, authorUsername: null, count: 0, dense: false }
)

const { t } = useI18n({ useScope: 'global' })
const directory = useAuthorDirectory()
const toast = useToast()
const busy = ref(false)

onMounted(() => {
  if (props.authorId) void directory.resolve([props.authorId])
  void directory.ensureRelations()
})
watch(() => props.authorId, (id) => { if (id) void directory.resolve([id]) })

const profile = computed(() => directory.profile(props.authorId))
const handle = computed(() => profile.value?.username ?? props.authorUsername ?? '')
const name = computed(() => profile.value?.display_name?.trim() || handle.value)
const action = computed(() => directory.action(props.authorId))
/** A handle is what makes a profile reachable; without one there is nowhere to go. */
const linkable = computed(() => !!handle.value)

function openProfile() {
  if (linkable.value) directory.openProfile(props.authorId, props.authorUsername)
}

function onMessage() {
  if (props.authorId) directory.dm(props.authorId, props.authorUsername)
}

async function onConnect() {
  if (!props.authorId || busy.value) return
  busy.value = true
  try {
    const { error } = await directory.connect(props.authorId)
    toast.add(error
      ? { title: t(`community.connect.errors.${error}`), color: 'error', duration: 4000 }
      : { title: t('community.connect.sent', { name: handle.value }), color: 'success', duration: 3000 })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <span class="author-chip" :class="{ 'author-chip--dense': dense }">
    <component
      :is="linkable ? 'button' : 'span'"
      :type="linkable ? 'button' : undefined"
      class="author-chip-id"
      :class="{ 'author-chip-id--link': linkable }"
      :aria-label="linkable ? t('community.artifact.viewProfile', { name: handle }) : undefined"
      @click="openProfile"
    >
      <UAvatar
        :src="profile?.avatar_url ?? undefined"
        :alt="name"
        :size="dense ? '3xs' : '2xs'"
        class="shrink-0"
      />
      <span class="author-chip-handle">@{{ handle || t('widget.chat.versionRail.unknownAuthor') }}</span>
      <span v-if="count > 1" class="author-chip-count">{{ count }}</span>
    </component>

    <!-- One action, chosen by what the server would actually allow. -->
    <UTooltip v-if="action === 'dm'" :text="t('community.artifact.messageAuthor', { name: handle })">
      <button
        type="button"
        class="author-chip-action"
        :aria-label="t('community.artifact.messageAuthor', { name: handle })"
        @click="onMessage"
      >
        <UIcon name="i-lucide-message-circle" class="size-3" />
      </button>
    </UTooltip>

    <UTooltip v-else-if="action === 'connect'" :text="t('community.artifact.connectAuthor', { name: handle })">
      <button
        type="button"
        class="author-chip-action"
        :disabled="busy"
        :aria-label="t('community.artifact.connectAuthor', { name: handle })"
        @click="onConnect"
      >
        <UIcon :name="busy ? 'i-lucide-loader-circle' : 'i-lucide-user-plus'" :class="['size-3', busy && 'animate-spin']" />
      </button>
    </UTooltip>

    <UTooltip v-else-if="action === 'pending'" :text="t('community.artifact.connectPending', { name: handle })">
      <span class="author-chip-action author-chip-action--inert" :aria-label="t('community.artifact.connectPending', { name: handle })">
        <UIcon name="i-lucide-clock" class="size-3" />
      </span>
    </UTooltip>
  </span>
</template>

<style scoped>
.author-chip {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.15rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-border) 80%, transparent);
  padding: 0.1rem 0.25rem 0.1rem 0.1rem;
  font-size: 10px;
  font-weight: 550;
  color: var(--ui-text-muted);
}

.author-chip-id {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 0.25rem;
  border-radius: 9999px;
  color: inherit;
}

.author-chip-id--link {
  cursor: pointer;
  transition: color 0.12s;
}

.author-chip-id--link:hover {
  color: var(--ui-text-highlighted);
}

.author-chip-handle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.author-chip-count {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-dimmed);
}

/* The action sits INSIDE the chip so it reads as "about this person", and stays a
   hit target of its own so tapping the handle still opens the profile. */
.author-chip-action {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  padding: 0.1rem;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.author-chip-action:hover:not(:disabled) {
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  color: var(--ui-primary);
}

.author-chip-action:disabled {
  cursor: default;
  opacity: 0.6;
}

.author-chip-action--inert {
  cursor: default;
}

.author-chip--dense {
  font-size: 9.5px;
}
</style>

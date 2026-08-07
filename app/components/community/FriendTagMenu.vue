<script setup lang="ts">
// "Add a tag" on a friend — the control that turns a mutual follow into a
// Friend, a Partner, someone from Work.
//
// It only appears once the two accounts are friends, because that is the rule
// the DB enforces: you can label people you are actually connected to, not
// anyone you happen to follow. When `isFriend` is false the button is disabled
// and says why, rather than vanishing — a control that silently isn't there
// teaches nothing about how to get it.
//
// Toggling keeps the menu open (people tag in bursts: Friend *and* Work) and is
// optimistic, so the chips beside the button move on the same frame.
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { FRIEND_TAGS, friendTagLabelKey, friendTagStyle } from '~/utils/community/friendTags'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  friendId: string
  /** Mutual follow in place? The server refuses tags otherwise. */
  isFriend: boolean
  /** Display name, for the accessible label on an icon-only trigger. */
  name?: string
  /** Icon-only trigger for tight action rows. */
  iconOnly?: boolean
  size?: 'xs' | 'sm' | 'md'
}>(), { name: '', iconOnly: false, size: 'sm' })

const { t } = useI18n({ useScope: 'global' })
const { tagsFor, hasTag, toggleTag, ensureLoaded, startRealtime, stopRealtime } = useFriendTags()

// Wherever the menu is, the viewer is looking at one person on purpose — a good
// moment to both load the map and keep it live, so tagging on another device
// shows up here without a reload.
onMounted(() => {
  void ensureLoaded()
  startRealtime()
})
onBeforeUnmount(stopRealtime)

const applied = computed(() => tagsFor(props.friendId))

/** The trigger wears the first tag's colour, so an already-tagged friend reads
 *  as tagged before the menu is ever opened. */
const leadIcon = computed(() =>
  applied.value.length ? friendTagStyle(applied.value[0]!).icon : 'i-lucide-tag'
)

const triggerLabel = computed(() =>
  applied.value.length
    ? t('community.friendTags.editTags')
    : t('community.friendTags.addTag')
)

async function onToggle(tag: string) {
  const { error } = await toggleTag(props.friendId, tag)
  if (!error) return
  notify({
    level: 'error',
    title: error === 'notFriend'
      ? t('community.friendTags.notFriend')
      : t('community.friendTags.saveFailed')
  })
}

const items = computed(() => [
  [{ label: t('community.friendTags.menuTitle'), type: 'label' as const }],
  FRIEND_TAGS.map((tag) => ({
    label: t(friendTagLabelKey(tag)),
    icon: friendTagStyle(tag).icon,
    type: 'checkbox' as const,
    checked: hasTag(props.friendId, tag),
    // preventDefault keeps the menu open so several tags can go on in one pass.
    onSelect: (e: Event) => {
      e.preventDefault()
      void onToggle(tag)
    },
    ui: { itemLeadingIcon: friendTagStyle(tag).text }
  }))
])
</script>

<template>
  <UTooltip
    v-if="!isFriend"
    :text="t('community.friendTags.friendsOnly')"
  >
    <UButton
      icon="i-lucide-tag"
      :label="iconOnly ? undefined : t('community.friendTags.addTag')"
      color="neutral"
      variant="ghost"
      :size="size"
      :square="iconOnly"
      disabled
      :aria-label="t('community.friendTags.addTag')"
    />
  </UTooltip>

  <UDropdownMenu
    v-else
    :items="items"
    :content="{ align: 'end' }"
    :ui="{ content: 'w-52' }"
  >
    <UButton
      :icon="leadIcon"
      :label="iconOnly ? undefined : triggerLabel"
      color="neutral"
      variant="ghost"
      :size="size"
      :square="iconOnly"
      :aria-label="name ? t('community.friendTags.tagPerson', { name }) : triggerLabel"
    />
  </UDropdownMenu>
</template>

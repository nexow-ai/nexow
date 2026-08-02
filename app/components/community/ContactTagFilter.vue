<script setup lang="ts">
// The second row under the Contacts scope: narrow the feed to one of the tags
// the viewer applied — Friends only, Family only, Work only.
//
// Built from the tags actually in use, not from the registry: offering "Mentor"
// to someone who never tagged a mentor is a chip that can only ever return an
// empty feed. So the row grows as people tag, and stays hidden entirely until
// the first tag exists — no dead controls before the feature has any data.
//
// The active chip takes the tag's own colour, which is the same colour its icon
// wears on profiles and post headers. That is the whole point of the palette:
// "green heart-handshake" means Friend everywhere in the app.
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { contactTagLabel, contactTagStyle } from '~/utils/community/contactTags'

defineProps<{ modelValue: string | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

const { t } = useI18n({ useScope: 'global' })
const { usedTags, countsByTag, ensureLoaded, startRealtime, stopRealtime } = useContactTags()

// The row's contents ARE the data, so it loads its own and stays live: tag
// someone on the profile page, come back, and the chip is already here.
onMounted(() => {
  void ensureLoaded()
  startRealtime()
})
onBeforeUnmount(stopRealtime)

const chips = computed(() =>
  usedTags.value.map((tag) => ({
    tag,
    label: contactTagLabel(tag, t),
    count: countsByTag.value[tag] ?? 0,
    style: contactTagStyle(tag)
  }))
)
</script>

<template>
  <div
    v-if="chips.length"
    class="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pt-2 sm:justify-center"
    role="group"
    :aria-label="t('community.contactTags.filterLabel')"
  >
    <button
      type="button"
      class="flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :class="modelValue === null
        ? 'bg-elevated text-highlighted shadow-xs ring-1 ring-inset ring-accented'
        : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
      :aria-pressed="modelValue === null"
      @click="emit('update:modelValue', null)"
    >
      <UIcon name="i-lucide-users" class="size-3.5 shrink-0" />
      <span>{{ t('community.contactTags.allContacts') }}</span>
    </button>

    <button
      v-for="chip in chips"
      :key="chip.tag"
      type="button"
      class="flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :class="modelValue === chip.tag
        ? [chip.style.tint, 'shadow-xs ring-1 ring-inset ring-accented']
        : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
      :aria-pressed="modelValue === chip.tag"
      @click="emit('update:modelValue', modelValue === chip.tag ? null : chip.tag)"
    >
      <UIcon
        :name="chip.style.icon"
        class="size-3.5 shrink-0"
        :class="modelValue === chip.tag ? '' : chip.style.text"
      />
      <span>{{ chip.label }}</span>
      <span class="tabular-nums opacity-60">{{ chip.count }}</span>
    </button>
  </div>
</template>

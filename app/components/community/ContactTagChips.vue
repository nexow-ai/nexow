<script setup lang="ts">
// The tags the viewer put on one contact, shown wherever that person appears:
// their profile, the contacts list, the header of their posts.
//
// Colour is never the only signal — every tag has its own icon too, so the row
// still reads for anyone who can't tell amber from orange, and still reads in a
// screenshot. `compact` drops to icons alone (post headers, dense rows) and
// keeps the name in a tooltip and the accessible label.
//
// Renders nothing at all when the viewer hasn't tagged this person, so callers
// can drop it into a layout unconditionally.
import { computed, onMounted } from 'vue'
import { contactTagLabel, contactTagStyle } from '~/utils/community/contactTags'

const props = withDefaults(defineProps<{
  contactId: string
  /** Icons only, no text — for dense rows where the name would crowd. */
  compact?: boolean
  /** Cap the row; the rest collapse into a "+N" chip. 0 = show all. */
  max?: number
}>(), { compact: false, max: 0 })

const { t } = useI18n({ useScope: 'global' })
const { tagsFor, ensureLoaded } = useContactTags()

// Chips appear in lists the viewer didn't navigate to on purpose (a feed row,
// a search result), so they pull the map themselves instead of relying on some
// ancestor having loaded it. The call is a no-op after the first.
onMounted(() => { void ensureLoaded() })

const tags = computed(() => tagsFor(props.contactId))
const shown = computed(() => (props.max > 0 ? tags.value.slice(0, props.max) : tags.value))
const overflow = computed(() => tags.value.length - shown.value.length)

function label(tag: string): string {
  return contactTagLabel(tag, t)
}

/** All names, for the tooltip on the "+N" chip and the row's aria-label. */
const allNames = computed(() => tags.value.map(label).join(', '))
</script>

<template>
  <!-- role="group" so the aria-label is honoured: on a bare div it is not. -->
  <div
    v-if="tags.length"
    class="flex flex-wrap items-center gap-1"
    role="group"
    :aria-label="t('community.contactTags.chipsLabel', { tags: allNames })"
  >
    <UTooltip
      v-for="tag in shown"
      :key="tag"
      :text="label(tag)"
      :disabled="!compact"
    >
      <span
        class="inline-flex shrink-0 items-center rounded-full font-medium"
        :class="[
          contactTagStyle(tag).tint,
          compact ? 'size-4 justify-center' : 'h-5 gap-1 px-1.5 text-[11px]'
        ]"
      >
        <UIcon :name="contactTagStyle(tag).icon" class="size-3 shrink-0" />
        <span v-if="!compact">{{ label(tag) }}</span>
        <span v-else class="sr-only">{{ label(tag) }}</span>
      </span>
    </UTooltip>

    <UTooltip v-if="overflow > 0" :text="allNames">
      <span
        class="inline-flex h-5 shrink-0 items-center rounded-full bg-elevated px-1.5 text-[11px] font-medium text-muted"
      >+{{ overflow }}</span>
    </UTooltip>
  </div>
</template>

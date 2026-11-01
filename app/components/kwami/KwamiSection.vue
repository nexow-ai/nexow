<script setup lang="ts">
// One collapsible group of Kwami controls — kwami-app's PanelSection: an icon, a
// small uppercase title, the section's own tools (link, dice) and a caret, then an
// optional one-line description over the controls.
//
// Open/closed is remembered per section in this browser only: it is how you like
// the panel laid out on this screen, not part of how your blob looks, so the key
// deliberately stays out of the synced settings (SETTINGS_DOC_KEYS).
const props = defineProps<{
  id: string
  title: string
  icon: string
  description?: string
  /** Before the user has opened or closed it themselves. */
  defaultOpen?: boolean
}>()

const sections = usePersistedJsonState<Record<string, boolean>>(
  'nexow-kwami-sections',
  () => ({}),
  (v): v is Record<string, boolean> => !!v && typeof v === 'object' && !Array.isArray(v)
)

const open = computed(() => sections.value[props.id] ?? props.defaultOpen ?? false)
const bodyId = computed(() => `kwami-section-${props.id}`)

function toggle() {
  sections.value = { ...sections.value, [props.id]: !open.value }
}
</script>

<template>
  <section class="border-b border-default/60 last:border-b-0">
    <div class="group flex items-center gap-1.5 py-2.5 pl-3 pr-2">
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-2 text-left"
        :aria-expanded="open"
        :aria-controls="bodyId"
        @click="toggle"
      >
        <UIcon
          :name="icon"
          class="size-3.5 shrink-0 transition-colors"
          :class="open ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
        />
        <h3
          class="truncate text-[10px] font-semibold uppercase tracking-[0.14em] transition-colors"
          :class="open ? 'text-highlighted' : 'text-muted group-hover:text-default'"
        >
          {{ title }}
        </h3>
      </button>
      <div class="flex shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
      <button
        type="button"
        tabindex="-1"
        aria-hidden="true"
        class="flex size-6 shrink-0 items-center justify-center rounded-md text-dimmed hover:text-default"
        @click="toggle"
      >
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3.5 transition-transform duration-200"
          :class="open ? '' : '-rotate-90'"
        />
      </button>
    </div>
    <div v-show="open" :id="bodyId" class="flex flex-col gap-3 px-3 pb-4">
      <p v-if="description" class="-mt-1 text-[11px] leading-snug text-dimmed">
        {{ description }}
      </p>
      <slot />
    </div>
  </section>
</template>

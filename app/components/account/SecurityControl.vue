<script setup lang="ts">
// One control on the Security tab, in one shape: an icon, a title with its status,
// ONE short sentence, and the action — at the top, where the eye lands, not under
// a wall of explanation.
//
// The long explanations (what it covers, how the key wrapping works, the caveats)
// are kept, but folded behind a native <details> disclosure. Native rather than a
// Reka collapsible on purpose: the content stays in the DOM, so find-in-page and
// screen readers still reach it, and nothing has to mount on open.
//
// Slots:
//   actions  buttons, top right (they wrap under the copy in a narrow panel)
//   default  live state that must stay visible (recovery codes, auto-lock, a warning)
//   details  the explanation, collapsed by default
defineProps<{
  icon: string
  title: string
  summary?: string
  /** Status pill beside the title. Omit for a card that has no on/off state. */
  status?: { label: string, color: 'success' | 'neutral' | 'warning' | 'error' | 'primary' }
  /** Tints the icon tile — success once the control is on. */
  active?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <article class="security-control flex flex-col gap-3 rounded-xl border border-default bg-elevated/30 p-4">
    <header class="flex flex-wrap items-start gap-x-3 gap-y-3">
      <div class="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <div
          class="grid size-9 shrink-0 place-items-center rounded-lg"
          :class="active ? 'bg-success/12 text-success' : 'bg-elevated text-muted'"
        >
          <UIcon :name="icon" class="size-[18px]" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="text-sm font-semibold text-highlighted">{{ title }}</h3>
            <UBadge v-if="status" :color="status.color" variant="subtle" size="sm">{{ status.label }}</UBadge>
          </div>
          <p v-if="summary" class="mt-0.5 text-sm leading-snug text-muted">{{ summary }}</p>
          <slot name="summary" />
        </div>
      </div>
      <div v-if="$slots.actions" class="flex shrink-0 flex-wrap items-center gap-2">
        <slot name="actions" />
      </div>
    </header>

    <slot />

    <details v-if="$slots.details" class="security-control__details group">
      <summary
        class="inline-flex cursor-pointer select-none list-none items-center gap-1 rounded-md text-xs font-medium text-muted transition-colors hover:text-highlighted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <UIcon name="i-lucide-chevron-right" class="size-3.5 transition-transform group-open:rotate-90" />
        {{ t('account.security.howItWorks') }}
      </summary>
      <div class="mt-2.5 flex flex-col gap-2 border-s-2 border-default ps-3 text-xs leading-relaxed text-muted">
        <slot name="details" />
      </div>
    </details>
  </article>
</template>

<style scoped>
.security-control__details > summary::-webkit-details-marker {
  display: none;
}
</style>

<script setup lang="ts">
// "You aren't on the latest version" — asked ONCE, on the way back to the running
// widget, when the builder's reading head is parked on an older commit.
//
// It exists because looking and running were split apart (see useWidgetVersionPick).
// Clicking a node on the version rail used to restore it, so reading v4's source
// silently swapped the code of a widget that might be on screen in front of someone.
// Now the rail only moves the reading head — which leaves exactly one question open,
// and this is where it gets asked: the widget is about to render, and there are two
// defensible answers to "which build?".
//
// Two buttons and no dismiss, on purpose. A third "not now" would leave the widget
// running something the user has not chosen while the panel behind it shows something
// else, which is the ambiguity this whole prompt exists to end. Both answers are
// cheap: neither writes a version, both are one rail click from being changed again.
//
// Rendered INSIDE the widget body (like WidgetsRepublishOverlay) rather than as an
// app-level dialog: it is about this one widget, on a canvas that may be showing a
// dozen, and a centred page modal would not say which one it meant.
const props = defineProps<{
  /** Ordinal of the newest commit, as the rail numbers it. Null when it can't be
   *  resolved (a pruned history) — the button then just says "latest". */
  latestN: number | null
  /** Ordinal of the commit the builder is reading. */
  pickedN: number | null
}>()

const emit = defineEmits<{ latest: []; picked: [] }>()

const { t } = useI18n({ useScope: 'global' })

/** `v4`, or a plain label when the numbering is unavailable. */
const pickedLabel = computed(() =>
  props.pickedN === null ? t('widget.versionRun.thatVersion') : `v${props.pickedN}`
)
const latestLabel = computed(() =>
  props.latestN === null ? t('widget.versionRun.latestShort') : `v${props.latestN}`
)
</script>

<template>
  <!-- pointerdown.stop: the canvas host folds a codeless widget back to its welcome
       hero on any pointerdown outside the widget body, and this sits inside a body
       that may have no code at all yet. -->
  <div
    class="absolute inset-0 z-30 flex items-center justify-center p-3"
    data-version-run-prompt
    role="dialog"
    aria-modal="true"
    :aria-label="t('widget.versionRun.title')"
    @pointerdown.stop
  >
    <div class="absolute inset-0 bg-default/70 backdrop-blur-[2px]" />
    <div class="relative w-full max-w-[17rem] rounded-lg border border-default bg-default p-3 shadow-xl">
      <p class="flex items-center gap-1.5 text-[12px] font-medium text-highlighted">
        <UIcon name="i-lucide-history" class="size-3.5 shrink-0 text-warning" />
        {{ t('widget.versionRun.title') }}
      </p>
      <p class="mt-1 text-[11px] leading-snug text-dimmed">
        {{ t('widget.versionRun.body', { picked: pickedLabel, latest: latestLabel }) }}
      </p>
      <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
        <UButton
          size="xs"
          color="primary"
          icon="i-lucide-arrow-up-to-line"
          :label="t('widget.versionRun.runLatest')"
          @click="emit('latest')"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-git-commit-vertical"
          :label="t('widget.versionRun.runPicked', { version: pickedLabel })"
          @click="emit('picked')"
        />
      </div>
    </div>
  </div>
</template>

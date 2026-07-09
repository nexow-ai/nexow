<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'

/**
 * UiModal — a thin wrapper over Nuxt UI's <UModal> that swaps the default
 * top-right "✕" close button for a clickable `Esc` <UKbd>. Pressing Escape
 * already dismisses the modal (Nuxt UI's default `dismissible` behaviour); the
 * kbd both advertises that shortcut and doubles as the click target — it renders
 * inside Reka UI's <DialogClose>, so a click closes the modal too.
 *
 * Transparent otherwise: every other prop/attr (title, description,
 * v-model:open, ui, …) falls through, and each named slot is re-exposed with its
 * scope. `:close="false"` removes the button; a consumer `#close` slot overrides
 * ours; and on non-dismissible modals we fall back to UModal's plain "✕" (an
 * "Esc" hint would be misleading where Escape can't close).
 *
 * Prefer <UiModal> over <UModal> app-wide so the Esc affordance stays uniform.
 */
withDefaults(
  defineProps<{
    /** Mirrors UModal's `close`; `false` removes the button entirely. */
    close?: boolean | Partial<ButtonProps>
    /** Mirrors UModal's `dismissible`; when `false` we keep the plain "✕". */
    dismissible?: boolean
  }>(),
  { close: true, dismissible: true },
)

defineOptions({ inheritAttrs: false })

const slots = useSlots()
const attrs = useAttrs()

const modalAttrs = computed(() => {
  const { ui: _ui, ...rest } = attrs
  return rest
})

const modalUi = computed(() => {
  const ui = (attrs.ui && typeof attrs.ui === 'object' ? attrs.ui : {}) as Record<string, string | undefined>
  return {
    ...ui,
    overlay: ['z-[120]', ui.overlay].filter(Boolean).join(' '),
    content: ['z-[130]', ui.content].filter(Boolean).join(' ')
  }
})
</script>

<template>
  <UModal v-bind="modalAttrs" :ui="modalUi" :close="close" :dismissible="dismissible">
    <!-- Re-expose every consumer-provided slot with its original scope. -->
    <template v-for="(_, name) in slots" #[name]="scope" :key="name">
      <slot :name="name" v-bind="scope ?? {}" />
    </template>

    <!-- Esc affordance: a kbd that dismisses on click. Skipped when the button
         is disabled, the consumer overrides #close, or the modal is
         non-dismissible (there UModal's plain "✕" renders instead). -->
    <template v-if="close !== false && dismissible !== false && !slots.close" #close>
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-label="$t('common.close')"
        class="absolute top-3.5 end-3.5"
      >
        <UKbd value="escape" size="sm" />
      </UButton>
    </template>
  </UModal>
</template>

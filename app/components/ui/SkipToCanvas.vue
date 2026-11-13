<script setup lang="ts">
// "Skip to widgets": the first thing Tab reaches, so a keyboard user doesn't
// have to walk the whole header and toolbar to get to their screen. Invisible
// until focused. Lands on the first widget box of the screen in view (boxes are
// focusable groups — WidgetBox.vue), or on the canvas when the screen is empty.
const { t } = useI18n({ useScope: 'global' })

function skip(e: Event) {
  e.preventDefault()
  const boxes = [...document.querySelectorAll<HTMLElement>('[data-widget-id][role="group"]')]
  // A hidden screen keeps its boxes mounted; take the first one actually on screen.
  const target = boxes.find((el) => el.offsetParent !== null && el.getClientRects().length > 0)
  if (target) {
    target.focus()
    return
  }
  document.querySelector<HTMLElement>('[data-canvas-root], main, #__nuxt')?.focus?.()
}
</script>

<template>
  <a
    href="#"
    class="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[1000] focus:rounded-md focus:bg-default focus:px-3 focus:py-2 focus:text-sm focus:text-highlighted focus:shadow-lg focus:ring-2 focus:ring-primary"
    @click="skip"
  >{{ t('common.skipToCanvas') }}</a>
</template>

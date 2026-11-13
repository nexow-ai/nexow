<script setup lang="ts">
// Wraps a trigger (the heart) with the quick-reaction tray: hover it for a beat on
// desktop, or long-press it on touch, and the 8 reactions float up above it. A
// plain click/tap still belongs to the trigger (it likes the post) — a long-press
// that opened the tray swallows the click that follows it.
const props = withDefaults(defineProps<{
  postId: string
  tone?: 'default' | 'dark'
  side?: 'top' | 'bottom' | 'left' | 'right'
  align?: 'start' | 'center' | 'end'
  disabled?: boolean
}>(), {
  tone: 'default',
  side: 'top',
  align: 'start',
  disabled: false
})

const emit = defineEmits<{ select: [emoji: string] }>()

const LONG_PRESS_MS = 420

const open = ref(false)
const pickerOpen = ref(false)
let pressTimer: ReturnType<typeof setTimeout> | null = null
let swallowClick = false

const shown = computed(() => !props.disabled && (open.value || pickerOpen.value))

function onOpenChange(next: boolean) {
  if (props.disabled) return
  // The nested full picker is portaled elsewhere, so leaving the tray for it
  // reads as "pointer left" — keep the tray while the picker is up.
  if (!next && pickerOpen.value) return
  open.value = next
}

function clearPress() {
  if (pressTimer) {
    clearTimeout(pressTimer)
    pressTimer = null
  }
}

function onTouchStart() {
  if (props.disabled) return
  clearPress()
  pressTimer = setTimeout(() => {
    pressTimer = null
    swallowClick = true
    open.value = true
    navigator.vibrate?.(8)
  }, LONG_PRESS_MS)
}

function onClickCapture(event: MouseEvent) {
  if (!swallowClick) return
  swallowClick = false
  event.preventDefault()
  event.stopPropagation()
}

function onSelect(emoji: string) {
  pickerOpen.value = false
  open.value = false
  emit('select', emoji)
}

onBeforeUnmount(clearPress)
</script>

<template>
  <UPopover
    :open="shown"
    mode="hover"
    :open-delay="360"
    :close-delay="180"
    :content="{ side, align, sideOffset: 6, collisionPadding: 8 }"
    :ui="{ content: tone === 'dark'
      ? 'rounded-full border border-white/10 bg-neutral-950/85 text-white shadow-2xl backdrop-blur-md'
      : 'rounded-full border border-default bg-default/95 shadow-xl backdrop-blur-md' }"
    @update:open="onOpenChange"
  >
    <span
      class="inline-flex"
      @touchstart.passive="onTouchStart"
      @touchend="clearPress"
      @touchmove.passive="clearPress"
      @touchcancel="clearPress"
      @click.capture="onClickCapture"
      @contextmenu="(e: Event) => { if (swallowClick || open) e.preventDefault() }"
    >
      <slot />
    </span>
    <template #content>
      <CommunityReactionTray
        :post-id="postId"
        :tone="tone"
        @select="onSelect"
        @picker="(value: boolean) => { pickerOpen = value }"
      />
    </template>
  </UPopover>
</template>

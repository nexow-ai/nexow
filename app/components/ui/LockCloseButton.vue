<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
/**
 * LockCloseButton — a single control that swaps between a "close" cross and a
 * "lock" icon using the global `icon-pop` transition (defined in
 * app/assets/css/main.css). Unlocking morphs the lock back into the cross.
 *
 * Replaces the duplicated <Transition name="icon-pop"> + two <UButton> blocks
 * found in WidgetBox.vue (widget remove / unlock) and AppHeader.vue (screen tab
 * remove / unlock). Consumers wire up the behaviour via the 'close'/'unlock'
 * emits and may override the aria labels per usage.
 */
const props = withDefaults(
  defineProps<{
    /** When true the lock icon is shown (click emits 'unlock'). */
    locked?: boolean
    /** When false and unlocked, nothing renders (e.g. last screen tab). */
    closable?: boolean
    /** UButton size token. */
    size?: ButtonProps['size']
    /** Accessible label for the close (cross) button. */
    closeLabel?: string
    /** Accessible label for the unlock (lock) button. */
    unlockLabel?: string
  }>(),
  {
    locked: false,
    closable: true,
    size: 'xs',
    closeLabel: undefined,
    unlockLabel: undefined,
  },
)

const emit = defineEmits<{
  close: []
  unlock: []
}>()

const { t } = useI18n({ useScope: 'global' })

const closeAria = computed(() => props.closeLabel ?? t('widget.close'))
const unlockAria = computed(() => props.unlockLabel ?? t('widget.unlock'))
</script>

<template>
  <Transition name="icon-pop" mode="out-in">
    <!-- Unlocked + closable: the close cross removes/closes the target. -->
    <UButton
      v-if="!props.locked && props.closable"
      key="close"
      icon="i-lucide-x"
      color="neutral"
      variant="ghost"
      :size="props.size"
      square
      :aria-label="closeAria"
      @pointerdown.stop
      @click="emit('close')"
    />
    <!-- Locked: the lock morphs back into the cross when unlocked. -->
    <UButton
      v-else-if="props.locked"
      key="unlock"
      icon="i-lucide-lock"
      color="neutral"
      variant="ghost"
      :size="props.size"
      square
      :aria-label="unlockAria"
      @pointerdown.stop
      @click="emit('unlock')"
    />
  </Transition>
</template>

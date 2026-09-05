<script setup lang="ts">
// Edit affordance for an owned post or comment — visible only inside the
// 1-hour edit window. The tooltip shows the remaining time before it locks.
import { formatPostEditRemaining, isPostEditable, postEditRemainingMs } from '~/utils/postEditWindow'

const props = defineProps<{ createdAt: string, ariaLabel?: string }>()
const emit = defineEmits<{ click: [] }>()

const { t } = useI18n({ useScope: 'global' })

// The SHARED 30s clock, not a private interval. This component mounts once per own
// post and once per own comment — on your own profile feed that is one timer per row —
// and the old hand-rolled interval was unconditional and cleared only on unmount. Worse,
// the template renders nothing once `editable` goes false (a 1-hour window that time can
// only carry further away), so every expired button went on ticking forever for a
// tooltip that can never come back. useNowTick is ref-counted: one interval app-wide,
// stopped when the last label unmounts. It exists precisely to replace copies like this.
const tick = useNowTick()

const editable = computed(() => isPostEditable(props.createdAt, tick.value))
const tooltip = computed(() =>
  t('community.post.editTooltip', {
    time: formatPostEditRemaining(postEditRemainingMs(props.createdAt, tick.value))
  })
)
</script>

<template>
  <UTooltip v-if="editable" :text="tooltip">
    <UButton
      icon="i-lucide-pencil"
      color="neutral"
      variant="ghost"
      size="3xs"
      square
      :aria-label="props.ariaLabel ?? $t('community.post.edit')"
      @click="emit('click')"
    />
  </UTooltip>
</template>

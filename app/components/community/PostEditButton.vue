<script setup lang="ts">
// Edit affordance for an owned post or comment — visible only inside the
// 1-hour edit window. The tooltip shows the remaining time before it locks.
import { formatPostEditRemaining, isPostEditable, postEditRemainingMs } from '~/utils/postEditWindow'

const props = defineProps<{ createdAt: string, ariaLabel?: string }>()
const emit = defineEmits<{ click: [] }>()

const { t } = useI18n({ useScope: 'global' })

const tick = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  timer = setInterval(() => { tick.value = Date.now() }, 30_000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})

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

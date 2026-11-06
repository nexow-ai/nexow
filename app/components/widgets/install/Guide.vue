<script setup lang="ts">
// Steps for the browsers that won't let a page start the install. They walk through it one at a
// time, with the control to look for drawn as it appears, because "tap Share" means little if
// you've never noticed that icon. On iOS the last step's arrow points at the toolbar.
import type { InstallStrategy } from '~/widgets/pwa/strategy'

const props = defineProps<{ strategy: InstallStrategy; name: string; icon?: string | null }>()
const { t } = useI18n({ useScope: 'global' })

interface Step {
  icon: string
  text: string
}

const steps = computed<Step[]>(() => {
  const s = props.strategy
  if (s.kind === 'ios-steps') {
    return [
      s.shareInMenu
        ? { icon: 'i-lucide-ellipsis', text: t('widget.install.guide.iosMenu') }
        : { icon: 'i-lucide-share', text: t('widget.install.guide.iosShare') },
      ...(s.shareInMenu ? [{ icon: 'i-lucide-share', text: t('widget.install.guide.iosShareInMenu') }] : []),
      { icon: 'i-lucide-square-plus', text: t('widget.install.guide.iosAdd') },
      { icon: 'i-lucide-smartphone', text: t('widget.install.guide.iosWebApp') },
      { icon: 'i-lucide-check', text: t('widget.install.guide.iosConfirm', { name: props.name }) }
    ]
  }
  if (s.kind === 'mac-safari-steps') {
    return [
      { icon: 'i-lucide-menu', text: t('widget.install.guide.macFile') },
      { icon: 'i-lucide-panel-bottom', text: t('widget.install.guide.macDock') },
      { icon: 'i-lucide-check', text: t('widget.install.guide.macConfirm', { name: props.name }) }
    ]
  }
  if (s.kind === 'firefox-android-steps') {
    return [
      { icon: 'i-lucide-ellipsis-vertical', text: t('widget.install.guide.firefoxMenu') },
      { icon: 'i-lucide-square-plus', text: t('widget.install.guide.firefoxAdd') },
      { icon: 'i-lucide-check', text: t('widget.install.guide.firefoxConfirm', { name: props.name }) }
    ]
  }
  return []
})

const active = ref(0)
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  // Walks through the steps so the eye knows where to look, and stops on motion preferences.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  timer = setInterval(() => {
    active.value = (active.value + 1) % Math.max(1, steps.value.length)
  }, 2600)
})
onBeforeUnmount(() => clearInterval(timer))

const pointsDown = computed(() => props.strategy.kind === 'ios-steps')
</script>

<template>
  <div class="flex flex-col gap-2">
    <ol class="flex flex-col gap-1.5">
      <li
        v-for="(step, index) in steps"
        :key="index"
        class="flex items-center gap-3 rounded-xl border p-2.5 text-sm transition-colors duration-300"
        :class="index === active ? 'border-primary/50 bg-primary/10 text-highlighted' : 'border-default text-toned'"
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-elevated">
          <UIcon :name="step.icon" class="size-4" />
        </span>
        <span class="min-w-0">{{ step.text }}</span>
      </li>
    </ol>
    <div v-if="pointsDown" class="install-arrow flex justify-center pt-1 text-primary" aria-hidden="true">
      <UIcon name="i-lucide-arrow-down" class="size-6" />
    </div>
  </div>
</template>

<style scoped>
.install-arrow { animation: install-nudge 1.4s ease-in-out infinite; }
@keyframes install-nudge {
  50% { transform: translateY(6px); }
}
@media (prefers-reduced-motion: reduce) {
  .install-arrow { animation: none; }
}
</style>

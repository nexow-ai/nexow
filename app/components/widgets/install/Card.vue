<script setup lang="ts">
// Everything an installed widget can show that isn't the widget: the install page, the question
// before a link signs a device in, and the honest answers for when it can't run.
import type { WidgetAppTicketPeek, WidgetAppView } from '~/composables/widgets/useWidgetAppLaunch'
import { iconInk } from '~/widgets/pwa/iconRender'
import type { InstallStrategy } from '~/widgets/pwa/strategy'

const props = defineProps<{
  view: WidgetAppView
  title: string
  icon: string | null
  accent: string
  strategy: InstallStrategy
  peek: WidgetAppTicketPeek | null
  confirming: boolean
  canPrompt: boolean
  installing: boolean
  installed: boolean
  installFailed: boolean
  showMenuHint: boolean
  /** The app's files are ready and a manifest is linked, so the browser can offer it. */
  ready: boolean
}>()

defineEmits<{
  install: []
  try: []
  accept: []
  decline: []
  signIn: []
  stepUp: []
  retry: []
  openNexow: []
}>()

const { t } = useI18n({ useScope: 'global' })

const message = computed(() => {
  switch (props.view) {
    case 'signin': return { icon: 'i-lucide-lock-keyhole', title: t('widget.install.state.signinTitle'), body: t('widget.install.state.signinBody') }
    case 'stepup': return { icon: 'i-lucide-shield-check', title: t('widget.install.state.stepupTitle'), body: t('widget.install.state.stepupBody') }
    case 'removed': return { icon: 'i-lucide-package-x', title: t('widget.install.state.removedTitle'), body: t('widget.install.state.removedBody') }
    case 'blocked': return { icon: 'i-lucide-shield-x', title: t('widget.install.state.blockedTitle'), body: t('widget.install.state.blockedBody') }
    case 'offline': return { icon: 'i-lucide-wifi-off', title: t('widget.install.state.offlineTitle'), body: t('widget.install.state.offlineBody') }
    case 'failed': return { icon: 'i-lucide-cloud-off', title: t('widget.install.state.failedTitle'), body: t('widget.install.state.failedBody') }
    default: return null
  }
})

const hasGuide = computed(() => ['ios-steps', 'mac-safari-steps', 'firefox-android-steps'].includes(props.strategy.kind))
const noInstallHere = computed(() => props.strategy.kind === 'use-another-browser' || props.strategy.kind === 'open-in-browser')
</script>

<template>
  <section class="install-card relative z-10 flex w-full max-w-md flex-col gap-4 rounded-3xl border border-white/10 bg-default/90 p-6 shadow-2xl backdrop-blur-xl">
    <header class="flex items-center gap-4">
      <img v-if="icon" :src="icon" alt="" class="size-16 shrink-0 rounded-2xl object-cover shadow-lg">
      <span v-else class="flex size-16 shrink-0 items-center justify-center rounded-2xl" :style="{ background: accent }">
        <UIcon name="i-lucide-box" class="size-7 text-white" />
      </span>
      <div class="min-w-0">
        <h1 class="truncate text-lg font-semibold text-highlighted">{{ title || t('widget.install.defaultName') }}</h1>
        <p class="text-xs text-muted">{{ t('widget.install.by') }}</p>
      </div>
    </header>

    <!-- Asking first -->
    <template v-if="view === 'confirm' && peek">
      <p class="text-sm text-toned">{{ t('widget.install.confirmBody', { title: peek.title }) }}</p>
      <p v-if="peek.account" class="rounded-xl bg-elevated p-3 text-sm font-medium text-highlighted">{{ t('widget.install.confirmAccount', { account: peek.account }) }}</p>
      <p class="text-xs text-muted">{{ t('widget.install.confirmHint') }}</p>
      <div class="flex flex-wrap gap-2">
        <UButton :label="peek.account ? t('widget.install.confirmContinueAs', { account: peek.account }) : t('widget.install.continue')" :loading="confirming" block @click="$emit('accept')" />
        <UButton :label="t('widget.install.confirmDecline')" color="neutral" variant="ghost" block :disabled="confirming" @click="$emit('decline')" />
      </div>
    </template>

    <!-- Something it can't do -->
    <template v-else-if="message">
      <div class="flex items-start gap-3">
        <UIcon :name="message.icon" class="mt-0.5 size-5 shrink-0 text-muted" />
        <div>
          <p class="text-sm font-medium text-highlighted">{{ message.title }}</p>
          <p class="mt-1 text-sm text-muted">{{ message.body }}</p>
        </div>
      </div>
      <UButton v-if="view === 'signin'" :label="t('widget.install.state.signIn')" block @click="$emit('signIn')" />
      <UButton v-else-if="view === 'stepup'" :label="t('widget.install.state.enterCode')" block @click="$emit('stepUp')" />
      <template v-else-if="view === 'removed'">
        <UButton :label="t('widget.install.state.openNexow')" block @click="$emit('openNexow')" />
        <UButton :label="t('widget.install.state.useAnother')" color="neutral" variant="ghost" block @click="$emit('signIn')" />
      </template>
      <UButton v-else-if="view === 'offline' || view === 'failed'" :label="t('widget.install.state.retry')" block @click="$emit('retry')" />
    </template>

    <!-- Installing -->
    <template v-else-if="view === 'install'">
      <template v-if="installed">
        <div class="flex items-center gap-3" role="status">
          <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
            <UIcon name="i-lucide-check" class="size-5" />
          </span>
          <p class="text-sm font-medium text-highlighted">{{ t('widget.install.doneBody') }}</p>
        </div>
      </template>
      <template v-else-if="noInstallHere">
        <p class="text-sm text-toned">{{ t(strategy.kind === 'open-in-browser' ? 'widget.install.link.browserBody' : 'widget.install.link.anotherBrowserBody') }}</p>
      </template>
      <WidgetsInstallGuide v-else-if="hasGuide" :strategy="strategy" :name="title" />
      <template v-else>
        <p class="text-sm text-toned">{{ t('widget.install.pageBody') }}</p>
        <UButton
          :label="canPrompt ? t('widget.install.install') : t('widget.install.preparing')"
          :disabled="!canPrompt"
          :loading="installing || (!canPrompt && !showMenuHint)"
          icon="i-lucide-download"
          block
          size="lg"
          :style="canPrompt ? { background: accent, color: iconInk(accent) } : undefined"
          @click="$emit('install')"
        />
        <p v-if="!canPrompt && showMenuHint" class="rounded-xl bg-elevated p-3 text-xs leading-relaxed text-toned">{{ t('widget.install.menuHint') }}</p>
      </template>
      <p v-if="installFailed" role="alert" class="text-xs text-error">{{ t('widget.install.errorGeneric') }}</p>
      <UButton :label="t('widget.install.tryIt')" icon="i-lucide-play" color="neutral" variant="ghost" block @click="$emit('try')" />
    </template>

    <div v-else class="flex justify-center py-4" role="status">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-muted" :aria-label="t('common.loading')" />
    </div>
  </section>
</template>

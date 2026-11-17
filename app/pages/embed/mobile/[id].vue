<script setup lang="ts">
import { prepareWidgetModules } from '~/widgets/mobileModuleCache'
import { hasNativePersistence } from '~/widgets/mobilePersistence/capability'
import { loadNativeWidget, mobileShellHealthPrelude, prepareNativeWidgetShell, setMobileShellState, type NativeWidgetLaunch } from '~/widgets/mobileOfflineShell'
import type { MobileRuntimeHost } from '~/widgets/mobileRuntime'

definePageMeta({ layout: false })
useHead({ title: 'Nexow widget', script: [{ key: 'native-shell-health', innerHTML: mobileShellHealthPrelude }], meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }, { name: 'robots', content: 'noindex,nofollow' }] })
const launch = shallowRef<NativeWidgetLaunch | null>(null)
const error = ref<string | null>(null)
const preparing = ref(false)
const shellWarning = ref<string | null>(null)
const shellWarmFailed = ref(false)
const shellWarming = ref(false)
let launchEpoch = 0
let warmAttempted = false
const { t, locale } = useI18n()
const moduleImports = shallowRef<Record<string, string>>({})
const moduleError = ref<string | null>(null)
const seed = computed(() => {
  const data = launch.value
  return data && !data.payload.dataSession ? { ownerId: data.proof.ownerId, persistenceLoaded: true as const, readAt: data.payload.readAt, stateRevision: data.payload.stateRevision ?? null, storeRevisions: data.payload.storeRevisions ?? {} } : null
})
async function open() {
  const epoch = ++launchEpoch
  warmAttempted = false
  launch.value = null
  shellWarning.value = null; shellWarmFailed.value = false; shellWarming.value = false
  setMobileShellState('preparing')
  preparing.value = true; error.value = null
  try {
    for (let attempt = 0; epoch === launchEpoch && !hasNativePersistence() && attempt < 60; attempt++) await new Promise(resolve => setTimeout(resolve, 50))
    if (epoch !== launchEpoch) return
    if (!hasNativePersistence()) throw new Error(t('widget.mobile.openInApp'))
    const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) ?? '')
    const scope = new URL(location.href).searchParams.get('shared') === '1' ? `shared-data:${id}` : id
    const loaded = await loadNativeWidget(scope)
    if (epoch !== launchEpoch) return
    moduleError.value = null
    moduleImports.value = {}
    const modules = await prepareWidgetModules(loaded.payload, { ownerId: loaded.proof.ownerId, widgetId: scope }, loaded.offline)
    if (epoch !== launchEpoch) return
    moduleImports.value = modules.imports
    moduleError.value = modules.warning
    launch.value = loaded
    setMobileShellState('ready')
    if (!loaded.offline) {
      shellWarning.value = t('widget.mobile.preparing')
    }
  } catch (failure) {
    if (epoch !== launchEpoch) return
    setMobileShellState('error'); error.value = (failure as Error).message || 'Your saved widget could not be opened.'
  }
  finally { if (epoch === launchEpoch) preparing.value = false }
}
async function warmShell(retry = false) {
  const current = launch.value, epoch = launchEpoch
  if (!current || current.offline || shellWarming.value || (!retry && warmAttempted)) return
  warmAttempted = true
  shellWarming.value = true; shellWarmFailed.value = false; shellWarning.value = t('widget.mobile.preparing')
  try {
    // Revealed normally follows SDK boot, but its loader timeout can also fire
    // early. Never promise an offline shell before lazy persistence is ready.
    const checkpoint = (window as unknown as MobileRuntimeHost).__nexowMobileHost?.checkpoint
    if (!checkpoint) throw new Error('Widget data is still loading.')
    const status = await checkpoint()
    if (epoch !== launchEpoch) return
    if (status.status === 'error' || status.status === 'conflict') throw new Error('Saved widget data needs attention.')
    await prepareNativeWidgetShell([locale.value])
    if (epoch === launchEpoch) shellWarning.value = null
  } catch {
    if (epoch === launchEpoch) { shellWarmFailed.value = true; shellWarning.value = t('widget.mobile.notReady') }
  } finally { if (epoch === launchEpoch) shellWarming.value = false }
}
onMounted(open)
onBeforeUnmount(() => { ++launchEpoch })
</script>

<template>
  <main class="h-dvh w-full overflow-hidden bg-default text-default">
    <ClientOnly>
      <div v-if="launch" class="flex h-dvh flex-col">
        <div v-if="launch.offline || shellWarning || moduleError" class="shrink-0 border-b border-default px-4 py-2 text-xs text-muted" role="status">
          {{ launch.offline ? t('widget.mobile.offline') : moduleError || shellWarning }}
          <button v-if="shellWarmFailed && !launch.offline" class="ml-2 rounded border border-default px-2 py-1" :disabled="shellWarming" @click="warmShell(true)">{{ t('widget.persistence.retry') }}</button>
        </div>
        <div class="min-h-0 flex-1">
          <WidgetsRuntime :code="launch.payload.code" :files="launch.payload.files" :widget-id="launch.payload.id" :title="launch.payload.title"
            :initial-state="launch.payload.state" :initial-store-items="launch.payload.storeItems"
            :mobile-auth-token="launch.proof.token" :mobile-data-session="launch.payload.dataSession ?? null"
            :mobile-module-imports="moduleImports" :mobile-persistence-seed="seed" :mobile-shared-snapshot="launch.payload.sharedSnapshot ?? null"
            :scores-game-key="launch.payload.gameKey ?? null" fill-viewport stats="off" @revealed="warmShell()" />
        </div>
      </div>
      <section v-else class="flex h-dvh items-center justify-center px-6 text-center">
        <div class="max-w-sm space-y-3">
          <h1 class="text-base font-semibold">{{ preparing ? t('widget.mobile.opening') : t('widget.mobile.openFailed') }}</h1>
          <p class="text-sm text-muted">{{ error }}</p>
          <button v-if="!preparing" class="rounded-lg border border-default px-4 py-2 text-sm" @click="open">{{ t('widget.persistence.retry') }}</button>
        </div>
      </section>
      <template #fallback><div class="flex h-dvh items-center justify-center text-sm text-muted">{{ t('widget.mobile.opening') }}</div></template>
    </ClientOnly>
  </main>
</template>

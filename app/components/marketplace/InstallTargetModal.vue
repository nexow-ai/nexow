<script setup lang="ts">
// INSTALL — WHICH SCREEN. The store's one rule for adding a widget: Install is the only
// action that puts a widget on a screen, and it says WHICH screen, explicitly. Opening
// or trying a template adds nothing; this dialog is the step between "I want it" and
// "it is on my canvas".
//
// The screen in front of you is preselected (the common case is one click), every
// other screen that accepts widgets is listed under its workspace, and locked screens
// are left out — the install would be refused there, so offering them would lie.
const props = defineProps<{
  open: boolean
  /** What is being installed, for the title. */
  title: string
  /** The install is on its way: the confirm button spins and nothing can be changed. */
  busy?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: [screenId: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const { workspaces, activeWorkspaceId, activeId } = useDashboards()

const groups = computed(() =>
  workspaces.value
    .map((w) => ({
      id: w.id,
      name: w.name,
      screens: w.dashboards.filter((d) => !d.locked).map((d) => ({ id: d.id, name: d.name }))
    }))
    .filter((w) => w.screens.length)
    // The workspace you are in first.
    .sort((a, b) => Number(b.id === activeWorkspaceId.value) - Number(a.id === activeWorkspaceId.value))
)

const allScreens = computed(() => groups.value.flatMap((g) => g.screens))
const picked = ref<string | null>(null)

// Every opening starts from the screen in front of you (or the first that can take it).
watch(
  () => props.open,
  (open) => {
    if (!open) return
    const current = allScreens.value.find((s) => s.id === activeId.value)
    picked.value = current?.id ?? allScreens.value[0]?.id ?? null
  },
  { immediate: true }
)

const pickedName = computed(() => allScreens.value.find((s) => s.id === picked.value)?.name ?? '')

function confirm() {
  if (picked.value && !props.busy) emit('confirm', picked.value)
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.templates.target.title', { title: props.title })"
    :description="t('marketplace.templates.target.body')"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3" data-testid="install-target">
        <p v-if="!groups.length" class="text-sm text-muted" data-testid="install-target-none">
          {{ t('marketplace.templates.target.none') }}
        </p>
        <section v-for="group in groups" :key="group.id" class="flex flex-col gap-1">
          <p class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ group.name }}</p>
          <button
            v-for="screen in group.screens"
            :key="screen.id"
            type="button"
            role="radio"
            :aria-checked="picked === screen.id"
            :disabled="props.busy"
            class="flex min-h-11 items-center gap-2.5 rounded-lg border px-3 py-2 text-start text-sm transition-colors"
            :class="picked === screen.id
              ? 'border-primary/60 bg-primary/10 text-highlighted'
              : 'border-default bg-elevated/30 text-default hover:bg-elevated/60'"
            :data-screen="screen.id"
            @click="picked = screen.id"
          >
            <UIcon
              :name="picked === screen.id ? 'i-lucide-circle-dot' : 'i-lucide-circle'"
              class="size-4 shrink-0"
              :class="picked === screen.id ? 'text-primary' : 'text-dimmed'"
            />
            <span class="min-w-0 flex-1 truncate">{{ screen.name }}</span>
            <span v-if="screen.id === activeId" class="shrink-0 text-[11px] text-muted">
              {{ t('marketplace.templates.target.current') }}
            </span>
          </button>
        </section>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton
          :label="t('marketplace.templates.target.cancel')"
          color="neutral"
          variant="soft"
          :disabled="props.busy"
          @click="emit('update:open', false)"
        />
        <UButton
          :label="pickedName ? t('marketplace.templates.target.confirm', { screen: pickedName }) : t('marketplace.templates.install')"
          icon="i-lucide-download"
          color="primary"
          :loading="props.busy"
          :disabled="!picked || props.busy"
          data-action="confirm-install"
          @click="confirm"
        />
      </div>
    </template>
  </UiModal>
</template>

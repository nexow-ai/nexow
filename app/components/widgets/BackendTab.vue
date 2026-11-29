<script setup lang="ts">
// The Backend tab, for EVERY code widget: what this widget serves and runs off the canvas.
//
//   * An APP widget (app.json + backend/index.js) gets its deployment — status, jobs, runs,
//     routes, secrets, members (AppBackendTab). A Public API section follows only when its
//     record still carries a declarative spec from before it had a backend: those endpoints
//     keep serving, and new ones belong in app.json as routes.
//   * Any other widget runs in the browser. It still has a Public API (declarative endpoints
//     served under the author's profile, no deployment needed), plus one card saying what a
//     real backend would add and how to ask for one.
//
// Which of the two is decided by the ACTIVE tree. The version record is read from IndexedDB
// after this mounts, and until it lands the tree is a placeholder that is never an app — so
// `loading` shows a skeleton instead of the browser-only card, which would be wrong for an
// app widget's first frames.
import type { WidgetFile } from '~/widgets/files'
import type { WidgetLineage } from '~/widgets/lineage'
import { isAppWidget } from '~/widgets/apps/tree'
import { useWidgetDraft } from '~/composables/widgets/useWidgetDraft'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

const props = defineProps<{
  widgetId: string
  widgetTitle: string
  /** The ACTIVE version's whole tree. */
  files: WidgetFile[]
  /** The active version has not been read yet. */
  loading?: boolean
  /** The widget record carries a declarative API spec. */
  hasApiSpec?: boolean
  lineageId?: string
  lineage?: WidgetLineage
  installed?: boolean
  activeVersionId?: string | null
  ordinals?: Record<string, number>
}>()

const { t } = useI18n({ useScope: 'global' })
const editorTabs = useWidgetEditorTab()
const draft = useWidgetDraft(() => props.widgetId)

const isApp = computed(() => isAppWidget(props.files))

/** Into Chat with a sentence to finish. Never over text the user already typed there. */
function addBackend(): void {
  if (!draft.draft.value.trim()) draft.set(t('widget.backend.browserOnly.prompt'))
  editorTabs.set(props.widgetId, 'prompt')
}
</script>

<template>
  <WidgetsAppBackendTab
    v-if="!loading && isApp"
    :widget-id="widgetId"
    :files="files"
    :lineage-id="lineageId"
    :lineage="lineage"
    :installed="installed"
    :active-version-id="activeVersionId"
    :ordinals="ordinals"
  >
    <WidgetsAutoTradeCard :widget-id="widgetId" />
    <WidgetsPublicApiSection
      v-if="hasApiSpec"
      :widget-id="widgetId"
      :widget-title="widgetTitle"
      legacy
    />
  </WidgetsAppBackendTab>

  <div
    v-else
    class="backend-tab flex h-full flex-col gap-2.5 overflow-y-auto p-2.5 text-sm [&>*]:shrink-0"
    :aria-busy="loading ? 'true' : undefined"
  >
    <template v-if="loading">
      <div v-for="n in 2" :key="n" class="backend-skeleton flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <USkeleton class="h-3 w-20" />
        <USkeleton class="h-7 w-full" />
      </div>
    </template>

    <template v-else>
      <WidgetsAutoTradeCard :widget-id="widgetId" />
      <!-- What runs where: in the browser, and what a backend would add. -->
      <div class="backend-browser-only flex flex-wrap items-start gap-2.5 rounded-lg border border-default bg-default/60 p-2.5">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-elevated">
          <UIcon name="i-lucide-monitor-smartphone" class="size-4 text-muted" />
        </span>
        <div class="flex min-w-[9rem] flex-1 flex-col gap-0.5">
          <p class="text-xs font-semibold text-highlighted">{{ t('widget.backend.browserOnly.title') }}</p>
          <p class="text-[11px] leading-snug text-muted">{{ t('widget.backend.browserOnly.body') }}</p>
        </div>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-server"
          class="ml-auto shrink-0"
          :label="t('widget.backend.browserOnly.add')"
          @click="addBackend"
        />
      </div>

      <WidgetsPublicApiSection :widget-id="widgetId" :widget-title="widgetTitle" />
    </template>
  </div>
</template>

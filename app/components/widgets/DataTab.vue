<script setup lang="ts">
// The Data tab: what a widget has stored, whichever way it stored it.
//
//   * An APP widget: its backend's collections (AppDataTab, widget_app_rows).
//   * A widget without a backend: the records its Public API stores (ApiRecordsTab,
//     widget_api_records). The tab only exists for one whose spec has records steps.
//
// Decided by the ACTIVE tree, which is read after mount — `loading` holds a skeleton
// until then, as BackendTab does, rather than mounting the wrong one first.
import type { WidgetFile } from '~/widgets/files'
import type { WidgetLineage } from '~/widgets/lineage'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { isAppWidget } from '~/widgets/apps/tree'

const props = defineProps<{
  widgetId: string
  /** The ACTIVE version's whole tree. */
  files: WidgetFile[]
  /** The active version has not been read yet. */
  loading?: boolean
  lineageId?: string
  lineage?: WidgetLineage
  /** The widget record's declarative spec, for a widget without a backend. */
  apiSpec?: WidgetApiSpec | null
}>()

const isApp = computed(() => isAppWidget(props.files))
</script>

<template>
  <div v-if="loading" class="data-tab-skeleton flex h-full min-h-0 gap-2 p-2.5" aria-busy="true">
    <div class="flex w-40 shrink-0 flex-col gap-1.5 rounded-lg border border-default p-2">
      <USkeleton v-for="n in 3" :key="n" class="h-6 w-full" />
    </div>
    <div class="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-default p-2">
      <USkeleton class="h-5 w-40" />
      <USkeleton v-for="n in 5" :key="n" class="h-6 w-full" />
    </div>
  </div>
  <WidgetsAppDataTab
    v-else-if="isApp"
    :widget-id="widgetId"
    :files="files"
    :lineage-id="lineageId"
    :lineage="lineage"
  />
  <WidgetsApiRecordsTab
    v-else
    :widget-id="widgetId"
    :lineage-id="lineageId"
    :spec="apiSpec"
  />
</template>

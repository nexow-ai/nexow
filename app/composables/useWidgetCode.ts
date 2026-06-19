// useWidgetCode — loads an agentic widget's active generated code from IndexedDB.
// The active code lives in IndexedDB (keyed by widget id); this exposes it as a
// ref alongside the active version id so the host can hydrate logs for it.
import type { Ref } from 'vue'
import { getActiveVersion } from '~/utils/widgetDb'

export function useWidgetCode(): {
  activeCode: Ref<string>
  activeVersionId: Ref<string | null>
  loadCode(widgetId: string): Promise<string | null>
} {
  const activeCode = ref('')
  const activeVersionId = ref<string | null>(null)

  async function loadCode(widgetId: string): Promise<string | null> {
    const v = await getActiveVersion(widgetId)
    activeCode.value = v?.code ?? ''
    activeVersionId.value = v?.id ?? null
    return v?.id ?? null
  }

  return { activeCode, activeVersionId, loadCode }
}

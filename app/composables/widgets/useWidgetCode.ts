// useWidgetCode — loads an agentic widget's active generated code from IndexedDB.
// The active code lives in IndexedDB (keyed by widget id); this exposes it as a
// ref alongside the active version id so the host can hydrate logs for it.
import type { Ref } from 'vue'
import { getActiveVersion } from '~/widgets/db'
import { versionFiles, type WidgetFile } from '~/widgets/files'

export function useWidgetCode(): {
  /** The ENTRY module's source — what the embed/image/hero checks read. */
  activeCode: Ref<string>
  /**
   * The active version's whole tree — what the RUNTIME must be handed. A multi-file
   * widget linked from `activeCode` alone fails on its first relative import ("index.js
   * imports './lib/x.js' but there is no lib/x.js in this widget"), because the sandbox
   * has no resolver: every file it may import has to be in the tree it is given.
   * Empty until a version is loaded.
   */
  activeFiles: Ref<WidgetFile[]>
  activeVersionId: Ref<string | null>
  loadCode(widgetId: string): Promise<string | null>
} {
  const activeCode = ref('')
  const activeFiles = ref<WidgetFile[]>([])
  const activeVersionId = ref<string | null>(null)

  async function loadCode(widgetId: string): Promise<string | null> {
    const v = await getActiveVersion(widgetId)
    activeCode.value = v?.code ?? ''
    activeFiles.value = v ? versionFiles(v) : []
    activeVersionId.value = v?.id ?? null
    return v?.id ?? null
  }

  return { activeCode, activeFiles, activeVersionId, loadCode }
}

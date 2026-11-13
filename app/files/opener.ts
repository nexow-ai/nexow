// How a component deep in the widget chat (a sent attachment's chip) opens one of the
// widget's files in the full-screen viewer: PromptChat provides the opener — it knows the
// widget, and mounts the modal — and the chip injects it. Absent: the chip is not a button.
import type { InjectionKey } from 'vue'

/** Open the widget file at this display path (`assets/report.pdf`). */
export type WidgetFileOpener = (path: string) => void

export const WIDGET_FILE_OPENER: InjectionKey<WidgetFileOpener> = Symbol('widget-file-opener')

/** The chip icon for a chat attachment (kind + type, since a .docx and a .csv are both
 *  'text' to the model). */
export function attachmentIconFor(a: { kind: string; mediaType?: string; name?: string }): string {
  if (a.kind === 'image') return 'i-lucide-image'
  if (a.kind === 'video') return 'i-lucide-film'
  if (a.kind === 'pdf') return 'i-lucide-file-text'
  const type = a.mediaType ?? ''
  if (type.includes('wordprocessingml') || /\.docx$/i.test(a.name ?? '')) return 'i-lucide-file-type'
  if (type === 'text/csv' || /\.(xlsx?|csv)$/i.test(a.name ?? '')) return 'i-lucide-sheet'
  return 'i-lucide-file-code-2'
}

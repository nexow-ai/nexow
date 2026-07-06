// Canvas geometry context for the box subtree (SCALABILITY_BACKLOG #21).
//
// DashboardCanvas used to prop-drill canvas-w / canvas-h and the whole siblings
// (topLevelItems) array into every WidgetBox/GroupBox — and siblings drilled further
// down into WidgetView. Both the live canvas size and the canvas-level item set are
// single shared values, so they belong in a provide/inject context the boxes read
// directly. This changes no runtime behaviour; it just removes the drill.
import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'

export interface CanvasContext {
  /** Live canvas pixel size; boxes derive their pixel geometry from these + fractions. */
  size: Ref<{ w: number; h: number }>
  /** Canvas-level items (free widgets + groups) for drag collision + link eligibility. */
  topLevelItems: Ref<Widget[]>
}

// Exported so a box mounted standalone in a test can provide its own context.
export const CANVAS_CONTEXT_KEY: InjectionKey<CanvasContext> = Symbol('nexow:canvasContext')

/** Provide the canvas geometry context to the box subtree (from DashboardCanvas). */
export function provideCanvasContext(ctx: CanvasContext): void {
  provide(CANVAS_CONTEXT_KEY, ctx)
}

/** Read the canvas context. Falls back to an empty canvas when unprovided (e.g. a box
 *  mounted outside a DashboardCanvas). */
export function useCanvasContext(): CanvasContext {
  return inject(CANVAS_CONTEXT_KEY, () => ({ size: ref({ w: 0, h: 0 }), topLevelItems: ref([]) }), true)
}

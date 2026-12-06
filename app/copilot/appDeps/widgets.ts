// The Copilot's hands on widgets, the screen recorder and web widgets (part of useCopilotAppDeps).

import { nextTick } from 'vue'
import { getWidgetRecord } from '~/widgets/db'
import type { WidgetAction } from '~/composables/widgets/useWidgetFocus'
import type { WidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { cloudBrowserFor } from '~/widgets/cloudBrowserRegistry'
import { recorderControl } from '~/capture/recorderControl'
import type { CopilotAppDeps } from '~/copilot/copilotAppTools'
import type { AppDepsContext } from './context'

export function widgetDeps(x: AppDepsContext): Pick<CopilotAppDeps, 'widget' | 'recorder' | 'web'> {
  const { dashboards, c, inCtx, findScreen, findWidget, activateWorkspaceOf, showWidget, overlayOf, assertCurrent, opts } = x
  return {
    widget: {
      view: async (hit, op, tab) => {
        opts.signal?.throwIfAborted()
        const z = c()
        const id = hit.widget.id
        const label = `"${hit.widget.title}"`
        const panelId=hit.widget.panelId
        if(panelId){
          const panel=z.customPanels.panels.value.find(item=>item.id===panelId && item.widgetId===id)
          if(!panel)throw new Error('That panel is no longer available.')
          if(op==='collapse')throw new Error('Panels currently support closing and restoring, but not a title-only strip. Use minimize to close this panel or expand to reopen it.')
          if(op==='collapse_to_tile' || op==='expand_from_tile')throw new Error('Panels do not support icon tiles. Use minimize to close this panel or expand to reopen it.')
          if(op==='open_builder' || op==='open_tab')throw new Error('Custom panels currently show their running widget; their canvas builder controls are not available inside the panel.')
          if(op==='minimize'){
            if(z.panelExpand.isPanelExpanded(panelId))z.panelExpand.collapsePanel()
            z.customPanels.setOpen(panelId,false)
            return `Closed the panel ${label}; its widget is retained.`
          }
          z.customPanels.setOpen(panelId,true)
          if(op==='fullscreen' || op==='maximize'){
            if(!z.panelExpand.isPanelExpanded(panelId))z.panelExpand.togglePanelExpanded(panelId)
            return `Opened the panel ${label} fullscreen.`
          }
          if(op==='restore' || op==='exit_fullscreen'){
            if(z.panelExpand.isPanelExpanded(panelId))z.panelExpand.collapsePanel()
            return `Restored the panel ${label} to its normal column.`
          }
          if(op==='refresh')z.rerender.rerender(id)
          return `Showing the panel ${label}.`
        }
        await showWidget(hit)
        opts.signal?.throwIfAborted()
        const dispatch = (a: WidgetAction) => {
          z.focus.focusedWidgetId.value = id
          z.focus.dispatchAction(a)
        }
        switch (op) {
          case 'focus':
            return `Showing ${label} on "${hit.screen.name}".`
          case 'maximize':
            if (overlayOf(id) === 'maximized') return `${label} is already maximized.`
            // From the widget's own fullscreen this switches it to maximized.
            dispatch('toggle-maximize')
            return `Maximized ${label}.`
          case 'restore': {
            const mode = overlayOf(id)
            if (!mode) return `${label} is already at its normal size.`
            dispatch(mode === 'fullscreen' ? 'toggle-fullscreen' : 'toggle-maximize')
            return `Restored ${label} to its normal size.`
          }
          case 'fullscreen':
            if (overlayOf(id) !== 'fullscreen') dispatch('toggle-fullscreen')
            return `Opened ${label} fullscreen.`
          case 'exit_fullscreen':
            if (overlayOf(id) === 'fullscreen') dispatch('toggle-fullscreen')
            return `Exited fullscreen for ${label}.`
          case 'collapse':
          case 'expand': {
            const collapsed = !!findWidget(id)?.d.widgets.find(widget => widget.id === id)?.collapsed
            if (collapsed !== (op === 'collapse')) dispatch('toggle-collapse')
            return `${op === 'collapse' ? 'Collapsed to title' : 'Expanded'} ${label}.`
          }
          case 'collapse_to_tile':
          case 'expand_from_tile': {
            // Read the live widget after mounting: the resolved tree may be stale,
            // and a lock can change while its workspace is being brought up.
            const live = findWidget(id)
            if (!live) throw new Error('That widget no longer exists.')
            if (live.d.locked || live.locked) throw new Error('The widget or its screen is locked — unlock it first.')
            const tiled = op === 'collapse_to_tile'
            const widget = live.d.widgets.find(item => item.id === id)!
            if (!!widget.tiled === tiled) return `${label} is already ${tiled ? 'collapsed to a tile' : 'expanded from its tile'}.`
            dispatch('toggle-tile')
            await nextTick()
            // A missing handler or an unavailable canvas must not report success.
            const applied = findWidget(id)?.d.widgets.find(item => item.id === id)
            if (!applied || !!applied.tiled !== tiled) {
              throw new Error(`Could not ${tiled ? 'collapse the widget to a tile' : 'expand the widget from its tile'}. Open its screen and try again.`)
            }
            return tiled ? `Collapsed ${label} to a tile.` : `Expanded ${label} from its tile to its previous size.`
          }
          case 'minimize':
            dispatch('minimize')
            return `Minimized ${label}.`
          case 'open_builder':
            z.editorTab.set(id, 'prompt')
            z.view.set(id, 'prompt')
            return `Opened the builder chat of ${label}.`
          case 'open_tab':
            z.editorTab.set(id, (tab ?? 'prompt') as WidgetEditorTab)
            z.view.set(id, 'prompt')
            return `Opened the ${tab ?? 'prompt'} tab of ${label}.`
          case 'show_ui':
            z.view.set(id, 'ui')
            return `Back to the running ${label}.`
          case 'refresh':
            z.rerender.rerender(id)
            return `Reloaded ${label}.`
        }
        return `Nothing to do for ${label}.`
      },
      rename: (id, title) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        if (hit.d.locked) throw new Error('The screen is locked — unlock it first.')
        dashboards.updateWidget(hit.d.id, id, { title })
      },
      close: async (id) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        if (hit.d.locked) throw new Error('The screen is locked — unlock it first.')
        if (!await dashboards.removeWidget(hit.d.id, id, { assertCurrent })) throw new Error('The widget could not be closed. Its data and position have been kept.')
        assertCurrent()
      },
      duplicate: async (id) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        dashboards.setActive(hit.d.id)
        const before = new Set(hit.d.widgets.map((w) => w.id))
        await dashboards.deployFromWidget(id)
        const after = findScreen(hit.d.id)?.d.widgets ?? []
        return after.find((w) => !before.has(w.id))?.id
      },
      moveToScreen: (id, screenId) => {
        const moved = dashboards.moveWidgetToScreen(id, screenId)
        if (!moved) throw new Error('The widget could not be moved (is either screen locked?).')
      },
      resize: (id, preset) => {
        const z=c()
        const panel=z.customPanels.panels.value.find(item=>item.widgetId===id)
        if(panel){
          const widths=new Map<string,number>([['hero',960],['wide',720],['tall',320],['card',380],['phone',320]])
          const width=widths.get(preset)
          if(width===undefined)throw new Error('Unknown panel size preset.')
          if(z.panelExpand.isPanelExpanded(panel.id))z.panelExpand.collapsePanel()
          z.panelBehavior.setWidth(panel.id,width)
          z.customPanels.setOpen(panel.id,true)
          return
        }
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        const ok = dashboards.reshapeWidgetToPreset(hit.d.id, id, preset as never)
        if (!ok) throw new Error('The widget could not be resized (is the screen locked?).')
      },
      setLock: (id, locked) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        if (hit.d.locked) throw new Error('The whole screen is locked — unlock the screen instead.')
        if (hit.locked !== locked) dashboards.toggleWidgetLock(hit.d.id, id)
      },
      setHidden: (id, hidden) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        activateWorkspaceOf(hit.d.id)
        if (hit.hidden !== hidden) dashboards.toggleWidgetHidden(hit.d.id, id)
      },
      saveToLibrary: async (id) => {
        const hit = findWidget(id)
        if (!hit) throw new Error('That widget no longer exists.')
        const entry = await c().library.saveWidgetToLibrary(id, hit.title)
        if (!entry) throw new Error('The widget has nothing to save yet.')
      },
      backend: async (id, op) => {
        const rec = await getWidgetRecord(id)
        const lineage = rec?.lineage?.id
        if (!lineage) return 'This widget has no backend.'
        const app = inCtx(() => useWidgetApp(() => id, () => lineage, { live: false }))
        await app.load()
        if (op === 'deploy') return (await app.deploy()) ? 'Deployed the backend.' : `The deploy did not go through${app.error.value ? `: ${app.error.value}` : '.'}`
        if (!app.deploymentId.value) return 'The backend is not deployed.'
        const ok = await app.pause(op === 'pause')
        return ok ? (op === 'pause' ? 'Paused the backend.' : 'Resumed the backend.') : `That did not go through${app.error.value ? `: ${app.error.value}` : '.'}`
      }
    },

    recorder: () => {
      const control = recorderControl()
      if (!control) return null
      // The browser's screen picker needs a click from a moment ago. If that moment has
      // passed (a slow claim, a stale card), say so instead of opening a picker that fails.
      return {
        ...control,
        start: async () => {
          const ua = (typeof navigator !== 'undefined' ? navigator : undefined)?.userActivation
          if (ua && !ua.isActive) throw new Error('The browser needs a direct click to start a screen recording and it has been too long since the tap. Ask the user to press Record in the toolbar\'s capture menu, or to try again.')
          // The confirmation card is still fading out (and, while it does, shows its generic
          // "Confirm order" copy). Let it finish so the first seconds of the take are the
          // app, not a dialog. Bounded, and well inside the click's activation window.
          if (typeof document !== 'undefined') {
            for (let i = 0; i < 24 && document.querySelector('[role="dialog"]'); i++) await new Promise((r) => setTimeout(r, 50))
          }
          await control.start()
        }
      }
    },

    web: {
      handle: (widgetId) => {
        const h = cloudBrowserFor(widgetId)
        return h ? { sessionId: h.sessionId, open: h.open, lastError: h.lastError } : null
      },
      drive: async (widgetId, sessionId, action) => {
        const h = cloudBrowserFor(widgetId)
        // Driving it is using it: the idle pause must not pull the browser away mid-task.
        h?.touch()
        const res = await fetch('/api/embeds/web/drive', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          // The widget's own tab: a browser may hold several (a link's new tab is a widget).
          body: JSON.stringify({ sessionId, action, ...(h?.pageId() ? { pageId: h.pageId() } : {}), ...(h?.keyBody() ?? {}) }),
          signal: opts.signal
        })
        if (!res.ok) {
          const data = await res.json().catch(() => null) as { statusMessage?: string, message?: string } | null
          throw new Error(data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`)
        }
        return await res.json()
      },
      addSite: (url, title) => dashboards.addSiteWidget({ url, title }),
      allowed: () => c().webAccess.allows('remoteBrowser')
    }
  }
}

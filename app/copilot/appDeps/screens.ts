// The Copilot's hands on workspaces and screens (part of useCopilotAppDeps' CopilotAppDeps).

import { nextTick } from 'vue'
import type { CopilotAppDeps } from '~/copilot/copilotAppTools'
import type { AppDepsContext } from './context'

export function screenDeps(x: AppDepsContext): Pick<CopilotAppDeps, 'goToScreen' | 'workspace' | 'screen'> {
  const { dashboards, c, findScreen, activateWorkspaceOf, assertCurrent } = x
  return {
    goToScreen: async (workspaceId, screenId) => {
      if (workspaceId !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(workspaceId)
      dashboards.setActive(screenId)
      await nextTick()
    },

    workspace: {
      create: (name, icon) => {
        const ws = dashboards.addWorkspace()
        dashboards.updateWorkspace(ws.id, icon ? { name, icon } : { name })
        const first = ws.dashboards[0]
        if (!first) throw new Error('The new workspace has no screen.')
        return { id: ws.id, name: ws.name, screenId: first.id }
      },
      rename: (id, name, icon) => {
        dashboards.updateWorkspace(id, icon ? { name, icon } : { name })
      },
      remove: (id) => {
        const before = dashboards.workspaces.value.length
        dashboards.removeWorkspace(id)
        if (dashboards.workspaces.value.length === before) throw new Error('That workspace could not be deleted.')
      }
    },

    screen: {
      create: (name, workspaceId) => {
        if (workspaceId && workspaceId !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(workspaceId)
        const d = dashboards.addDashboard()
        if (name) dashboards.renameDashboard(d.id, name)
        return { id: d.id, name: name || d.name }
      },
      rename: (id, name) => dashboards.renameDashboard(id, name),
      close: async (id) => {
        const d = activateWorkspaceOf(id)
        if (dashboards.dashboards.value.length <= 1) throw new Error('It is the only screen of its workspace — it cannot be closed.')
        const ok = await c().screenClose.closeScreen(d, { assertCurrent })
        assertCurrent()
        if (!ok || findScreen(id)) throw new Error('The screen could not be closed (saving it to the library failed).')
      },
      duplicate: async (id) => {
        const src = activateWorkspaceOf(id)
        const ids = src.widgets.map((w) => w.id)
        const copy = dashboards.addDashboard()
        const name = `${src.name} copy`
        dashboards.renameDashboard(copy.id, name)
        // deployFromWidget copies each widget (versions, thread, icon) onto the
        // active screen — the new one.
        for (const wid of ids) await dashboards.deployFromWidget(wid)
        try {
          dashboards.tidyLayout(copy.id, { force: true })
        } catch { /* layout is a finish */ }
        return { id: copy.id, name }
      },
      moveToWorkspace: (id, workspaceId) => {
        const hit = findScreen(id)
        const target = dashboards.workspaces.value.find((w) => w.id === workspaceId)
        if (!hit || !target) throw new Error('That screen or workspace no longer exists.')
        if (hit.ws.dashboards.length <= 1) throw new Error('It is the only screen of its workspace — it cannot be moved out.')
        // Same shape as the undo history's restore: a whole-array write persists.
        const next = dashboards.workspaces.value.map((ws) => {
          if (ws.id === hit.ws.id) return { ...ws, dashboards: ws.dashboards.filter((d) => d.id !== id), activeDashboardId: ws.activeDashboardId === id ? (ws.dashboards.find((d) => d.id !== id)?.id ?? '') : ws.activeDashboardId }
          if (ws.id === workspaceId) return { ...ws, dashboards: [...ws.dashboards, hit.d] }
          return ws
        })
        dashboards.workspaces.value = next
      },
      setLock: (id, locked) => {
        const d = activateWorkspaceOf(id)
        if (!!d.locked !== locked) dashboards.toggleLock(id)
      },
      clear: async (id) => {
        const d = activateWorkspaceOf(id)
        if (d.locked) throw new Error('The screen is locked — unlock it first.')
        if (!await dashboards.clearWidgets(id, { assertCurrent })) throw new Error('The screen could not be cleared. Its widgets have been kept.')
        assertCurrent()
      },
      tidy: (id, style) => {
        activateWorkspaceOf(id)
        return dashboards.tidyLayout(id, { force: true, ...(style ? { style: style as never } : {}) })
      },
      setZoom: (id, zoom) => {
        const d = activateWorkspaceOf(id)
        dashboards.setCanvasZoom(zoom, id)
        return d.zoom ?? zoom
      },
      setScroll: (id, axes) => {
        assertCurrent()
        const d = activateWorkspaceOf(id)
        if (axes.x !== undefined && (d.allowXScroll !== false) !== axes.x) dashboards.toggleAllowXScroll(id)
        if (axes.y !== undefined && (d.allowYScroll !== false) !== axes.y) dashboards.toggleAllowYScroll(id)
      }
    }
  }
}

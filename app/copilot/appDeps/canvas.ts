// The Copilot's hands on screen content, the canvas and board elements, and its eyes:
// look, widget actions and widget data (part of useCopilotAppDeps).

import { focusCanvas } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { captureBoard, presentCanvas } from '~/widgets/dashboards/canvas/useBoardTools'
import { describeElements, overlappingElements } from '~/copilot/canvasElements'
import { getWidgetRecord, getWidgetState } from '~/widgets/db'
import { versionFiles } from '~/widgets/files'
import { appManifestOf } from '~/widgets/apps/tree'
import { formatWidgetReadout } from '~/copilot/widgetReadout'
import { requestWidgetAction } from '~/widgets/widgetActions'
import type { AppTreeWidget, ScreenHit } from '~/copilot/appActions'
import type { AppToolImage, CopilotAppDeps } from '~/copilot/copilotAppTools'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetAppData } from '~/composables/widgets/useWidgetAppData'
import { screenBoxes } from '~/copilot/canvasArrange'
import { putAsset, assetBytes } from '~/widgets/assetStore'
import { commitAssetChange } from '~/widgets/assetCommit'
import { fileWidgetTree } from '~/files/fileWidgetTree'
import { downloadMedia } from '~/widgets/mediaDownload'
import { assetFiles } from '~/widgets/assets'
import { LOOK_MAX_WIDGETS, LOOK_READOUT_CHARS, waitFor, toModelImage } from './helpers'
import type { AppDepsContext } from './context'

export function canvasDeps(x: AppDepsContext): Pick<CopilotAppDeps, 'content' | 'canvas' | 'elements' | 'look' | 'widgetRuntime' | 'readWidgetData'> {
  const { dashboards, c, inCtx, tree, showWidget, opts } = x
  return {
    content: {
      addFile: async (blob, name) => {
        const d = dashboards.activeDashboard.value
        if (!d || d.locked) return null
        const pointer = await putAsset(blob, { name })
        const tree = fileWidgetTree(pointer)
        if (!(await dashboards.addFileWidget({ tree }, d.id))) return null
        // addFileWidget pushes the new box last.
        return { widgetId: d.widgets[d.widgets.length - 1]?.id ?? null, title: tree.title }
      },
      download: (url) => downloadMedia(url, { signal: opts.signal }),
      publish: async (blob, name) => {
        const userId = c().auth.userId.value
        if (!userId) throw new Error('Sign in to add pictures and videos to the canvas.')
        return c().imageUpload.uploadDashboardImage(new File([blob], name, { type: blob.type }), userId)
      },
      addSite: (url, title) => dashboards.addSiteWidget({ url, title }),
      webEmbedAllowed: () => c().webAccess.allows('insert'),
      readSheet: async (widgetId) => {
        const record = await getWidgetRecord(widgetId)
        const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? null
        const hit = assetFiles(versionFiles(version)).find((a) => a.pointer.kind === 'excel')
        if (!hit) return null
        return { bytes: await assetBytes(hit.pointer), name: hit.pointer.name, path: hit.path, ext: hit.pointer.ext }
      },
      replaceFile: async (widgetId, path, blob, name) => {
        const pointer = await putAsset(blob, { name })
        const res = await commitAssetChange(widgetId, { put: [{ path, pointer }] })
        return res.error
      }
    },

    canvas: {
      boxes: () => {
        const d = dashboards.activeDashboard.value
        return d ? screenBoxes(d) : []
      },
      arrange: (plan) => {
        const d = dashboards.activeDashboard.value
        if (!d || d.locked) return null
        return dashboards.applyArrangeMoves(plan.moves, d.id)
      }
    },

    elements: {
      list: () => dashboards.activeDashboard.value?.boardElements ?? [],
      // The canvas the screen on display measured (what fractions are relative to);
      // the window only before the first measurement.
      canvas: () => {
        const m = dashboards.canvasSize.value
        if (m.w && m.h) return m
        return import.meta.client ? { w: window.innerWidth, h: Math.max(200, window.innerHeight - 40) } : { w: 1280, h: 720 }
      },
      apply: (plan) => dashboards.applyBoardPlan(plan),
      others: () => {
        const d = dashboards.activeDashboard.value
        return d ? screenBoxes(d).filter((b) => b.kind !== 'element') : []
      },
      focus: (ids) => {
        const d = dashboards.activeDashboard.value
        return d ? focusCanvas(d.id, ids) : false
      },
      present: (ids) => {
        const d = dashboards.activeDashboard.value
        return d ? presentCanvas(d.id, ids) : false
      }
    },

    look: async (widgetIds) => {
      const z = c()
      const all = tree()
      let targets: Array<ScreenHit & { widget: AppTreeWidget }>
      if (widgetIds?.length) {
        targets = []
        for (const ws of all.workspaces) {
          ws.screens.forEach((s, i) => {
            for (const w of s.widgets ?? []) if (widgetIds.includes(w.id)) targets.push({ workspace: ws, screen: s, index: i + 1, widget: w })
          })
        }
      } else {
        const d = dashboards.activeDashboard.value
        const ws = all.workspaces.find((w) => w.id === all.activeWorkspaceId)
        const s = ws?.screens.find((x) => x.id === all.activeScreenId)
        const visible = (d?.widgets ?? [])
          .filter((w) => !w.hidden && !w.groupId)
          .sort((a, b) => (a.fy - b.fy) || (a.fx - b.fx))
          .slice(0, LOOK_MAX_WIDGETS)
        targets = ws && s ? visible.map((w) => ({ workspace: ws, screen: s, index: ws.screens.indexOf(s) + 1, widget: { id: w.id, title: w.title } })) : []
      }
      const hidden = typeof document !== 'undefined' && document.visibilityState !== 'visible'
      const images: AppToolImage[] = []
      const parts: string[] = []
      // The whole screen asked for and it has a board: one picture of everything on it
      // (notes, shapes, arrows, cards — and the widgets among them), framed at once, plus
      // the element list and whatever sits on top of something else.
      const board = !widgetIds?.length ? dashboards.activeDashboard.value : undefined
      const els = board?.boardElements ?? []
      if (board && els.length) {
        let seen = ''
        if (hidden) seen = '(The app tab is in the background, so no picture of the board could be taken.)'
        else {
          const shot = await captureBoard(board.id)
          const img = shot ? await toModelImage(shot.toDataURL('image/jpeg', 0.85)) : null
          if (img) {
            images.push(img)
            seen = `(Picture ${images.length} shows the whole board.)`
          } else seen = '(The board could not be photographed — the screen is not on display, or it is a phone layout.)'
        }
        const clash = overlappingElements(els)
        const overlaps = clash.length
          ? `\nOverlapping boxes (move one of each pair with canvas_elements update x/y): ${clash.slice(0, 20).map(([a, b]) => `${a}↔${b}`).join(', ')}${clash.length > 20 ? ` … ${clash.length - 20} more` : ''}`
          : ''
        parts.push(`## Board — ${board.name}\n${seen}${overlaps}\n${describeElements(els)}`)
      }
      if (!targets.length && !parts.length) return { text: 'There is nothing on this screen to look at.', images: [] }
      targets = targets.slice(0, LOOK_MAX_WIDGETS)

      if (widgetIds?.length && !hidden) await showWidget(targets[0]!)
      for (const hit of targets) {
        const [state, record] = await Promise.all([
          getWidgetState(hit.widget.id).catch(() => undefined),
          getWidgetRecord(hit.widget.id).catch(() => undefined)
        ])
        const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? record?.versions.at(-1) ?? null
        let readout = formatWidgetReadout({ widgetId: hit.widget.id, title: hit.widget.title, version, versionCount: record?.versions.length, state, offset: 0 })
        if (readout.length > LOOK_READOUT_CHARS) readout = `${readout.slice(0, LOOK_READOUT_CHARS)}… (read_widget has the rest of the source)`
        let seen = ''
        if (hidden) {
          seen = '(The app tab is in the background, so no picture could be taken.)'
        } else if (await waitFor(() => z.capture.isCapturable(hit.widget.id), 5000)) {
          try {
            const shot = await z.capture.snapshotWidget({ id: hit.widget.id })
            const img = await toModelImage(shot.dataUrl)
            if (img) {
              images.push(img)
              seen = `(Picture ${images.length} shows "${hit.widget.title}".)`
            } else {
              seen = '(The picture was too large to send.)'
            }
          } catch {
            seen = '(The picture could not be taken.)'
          }
        } else {
          seen = '(The widget is not running on screen, so no picture was taken.)'
        }
        parts.push(`## ${hit.widget.title} — ${hit.workspace.name} › ${hit.screen.name}\n${seen}\n${readout}`)
      }
      return { text: parts.join('\n\n'), images }
    },

    widgetRuntime: (widgetId, action, input) => requestWidgetAction(widgetId,action,input,opts.signal),
    readWidgetData: async (widgetId, o) => {
      const rec = await getWidgetRecord(widgetId)
      if (!rec) return 'That widget has no record.'
      const version = rec.versions.find((v) => v.id === rec.activeVersionId) ?? rec.versions.at(-1) ?? null
      const manifest = (() => {
        const v = appManifestOf(versionFiles(version))
        return v?.ok ? v.manifest : null
      })()
      const lineage = rec.lineage?.id
      if (!manifest || !lineage) return 'This widget has no backend data store.'
      const app = inCtx(() => useWidgetApp(() => widgetId, () => lineage, { live: false }))
      await app.load()
      if (!app.deploymentId.value) return 'The widget\'s backend is not deployed, so it holds no data yet.'
      const data = inCtx(() => useWidgetAppData(() => app.deploymentId.value, () => manifest, () => lineage))
      const tables = data.collections.value
      if (!o.table) {
        await data.loadCounts()
        if (!tables.length) return 'The backend declares no tables.'
        return `Tables: ${tables.map((tb) => `${tb.name} (${data.counts.value[tb.name] ?? '?'} rows; fields: ${Object.keys(tb.schema).join(', ') || 'free-form'})`).join('; ')}`
      }
      const table = tables.find((tb) => tb.name === o.table) ?? tables.find((tb) => tb.name.toLowerCase() === o.table!.toLowerCase())
      if (!table) return `No table "${o.table}". Tables: ${tables.map((tb) => tb.name).join(', ') || 'none'}.`
      const { rows, total } = await data.query({ collection: table.name, sort: o.sort ? { field: o.sort, dir: 'desc' } : null, page: 0, pageSize: o.limit })
      const body = JSON.stringify(rows.map((r) => ({ id: r.id, ...r.data, created_at: r.created_at })))
      return `${rows.length} of ${total} row(s) from ${table.name}:\n${body.length > 12_000 ? `${body.slice(0, 12_000)}… (truncated)` : body}`
    }
  }
}

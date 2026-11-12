// Reactive store + actions for Links (inter-widget glue). Mirrors useWidgetLibrary
// for the data side and useWidgetVersions for the generate/restore/save flow. The
// reactive `links` ref (useState) is the single source the routing hub
// (useWidgetBus) reads to decide where events go, so every mutation refreshes it.

import { computed } from 'vue'
import { totalTokens } from '~/codegen/usage'
import { recordUsage } from '~/composables/account/useUsage'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { useLinkAI } from '~/composables/codegen/useLinkAI'
import { getWidgetRecord, type WidgetRecord } from '~/widgets/db'
import { wireSource } from '~/widgets/busTopics'
import { broadcastStoreChange, onStoreChange } from '~/utils/persistence/crossTab'

// Registers the cross-tab links subscriber only once, however many components use
// the composable.
let _linksCrossTabBound = false
import {
  addLink,
  addLinkVersion,
  deleteLink,
  getAllLinks,
  renameLink,
  setActiveLinkVersion,
  setLinkBidirectional,
  setLinkEnabled,
  updateLinkVersionCode,
  activeLinkCode,
  type Link
} from '~/widgets/db/linkDb'

/** The active version of a widget record as the wire generator should see it: every
 *  frontend file, not `version.code` (the entry module alone) — a multi-file widget's
 *  ctx.emit / ctx.on usually live in a sub-module, so the entry showed the model no
 *  topics at all. See wireSource. */
function recordWireSource(rec: WidgetRecord | undefined): string {
  if (!rec || !rec.activeVersionId) return ''
  return wireSource(rec.versions.find((v) => v.id === rec.activeVersionId))
}

export function useLinks() {
  const links = useState<Link[]>('nexow-links', () => [])
  const linkLogs = useLinkLogs()
  // One AI instance per composable use; the editing panel reads these for its
  // live streaming preview. The hub's use of this composable ignores them.
  const { generate: generateCode, generateTitle, generating, streamedCode, error, abort } = useLinkAI()
  // For stamping usage events with what actually ran (model + who paid).
  const { mode, model } = useApiKey()

  async function load() {
    if (import.meta.client) links.value = await getAllLinks()
  }

  // Reload after a LOCAL mutation, then tell other tabs so their in-memory links
  // (which can't observe our IndexedDB write) refresh too — reload/LWW, not a merge.
  async function commit() {
    await load()
    broadcastStoreChange('links')
  }

  // Another tab mutated the links store → reload ours from IndexedDB. Registered
  // once; the plain load() (no re-broadcast) keeps it loop-free.
  if (import.meta.client && !_linksCrossTabBound) {
    _linksCrossTabBound = true
    onStoreChange('links', () => {
      void load()
    })
  }

  /** Links touching a widget (either endpoint), newest first. */
  function linksFor(widgetId: string) {
    return computed(() =>
      links.value.filter((l) => l.sourceWidgetId === widgetId || l.targetWidgetId === widgetId)
    )
  }

  function get(id: string): Link | undefined {
    return links.value.find((l) => l.id === id)
  }

  /** The Link wiring these two widgets, whichever way round it was created. */
  function findBetween(a: string, b: string): Link | undefined {
    return links.value.find(
      (l) =>
        (l.sourceWidgetId === a && l.targetWidgetId === b) ||
        (l.sourceWidgetId === b && l.targetWidgetId === a)
    )
  }

  /**
   * Wire two widgets — UPSERT on the PAIR, not a blind insert. A pair of widgets has
   * one Link between them (that is the model every entry point already assumed: the
   * canvas "Link to…" gesture opened the existing one rather than adding a second),
   * but the picker and the natural-language planner called this directly and each
   * created a duplicate. Two Links between the same widgets both route the same
   * events, so the second one silently doubles every delivery — and the editor for one
   * shows none of the other's code.
   *
   * A `bidirectional` request is applied to an existing Link because it changes what
   * the wiring DOES; the title is left alone, since it may be one the user chose.
   */
  async function create(input: {
    sourceWidgetId: string
    targetWidgetId: string
    bidirectional?: boolean
    title?: string
  }): Promise<Link> {
    const existing = findBetween(input.sourceWidgetId, input.targetWidgetId)
    if (existing) {
      if (input.bidirectional !== undefined && input.bidirectional !== existing.bidirectional) {
        await setLinkBidirectional(existing.id, input.bidirectional)
        await commit()
        return get(existing.id) ?? existing
      }
      return existing
    }
    const link = await addLink(input)
    await commit()
    return link
  }

  /** Generate (or refine) a Link's code from a natural-language prompt. Feeds the
   *  model both endpoint widgets' code so it can infer the topics each side
   *  emits/accepts. Returns a saved flag, or null on failure. */
  async function generate(id: string, promptText: string): Promise<{ savedVersion: boolean } | null> {
    const link = get(id)
    const text = promptText.trim()
    if (!link || !text) return null
    // Re-entrancy guard: a concurrent generate would interleave the shared stream
    // state and compute parentId from a now-stale active version.
    if (generating.value) return null
    try {
      const [a, b] = await Promise.all([
        getWidgetRecord(link.sourceWidgetId),
        getWidgetRecord(link.targetWidgetId)
      ])
      const { code, usage } = await generateCode({
        prompt: text,
        bidirectional: link.bidirectional,
        previousCode: activeLinkCode(link) || undefined,
        history: link.versions.map((v) => ({ prompt: v.prompt })),
        source: { code: recordWireSource(a), history: (a?.versions ?? []).map((v) => ({ prompt: v.prompt })) },
        target: { code: recordWireSource(b), history: (b?.versions ?? []).map((v) => ({ prompt: v.prompt })) }
      })
      await addLinkVersion(id, { prompt: text, code, parentId: link.activeVersionId ?? undefined })
      await commit()
      // Account the spend (fire-and-forget) against this link.
      if (usage && totalTokens(usage) > 0) {
        void recordUsage({ kind: 'link', mode: mode.value, model: model.value, label: text, linkId: id, usage })
      }
      return { savedVersion: true }
    } catch {
      return null
    }
  }

  async function restore(id: string, versionId: string) {
    await setActiveLinkVersion(id, versionId)
    await commit()
  }

  /** Append an edited draft as a new version (if it differs from active). */
  async function saveCode(id: string, draft: string): Promise<{ savedVersion: boolean } | null> {
    const link = get(id)
    if (!link || !draft.trim() || draft === activeLinkCode(link)) return null
    await addLinkVersion(id, {
      prompt: link.versions.find((v) => v.id === link.activeVersionId)?.prompt ?? '(manual edit)',
      code: draft,
      parentId: link.activeVersionId ?? undefined
    })
    await commit()
    return { savedVersion: true }
  }

  /** Overwrite the active version's code in place. */
  async function updateCurrent(id: string, draft: string): Promise<{ savedVersion: boolean } | null> {
    const link = get(id)
    if (!link || !link.activeVersionId || !draft.trim() || draft === activeLinkCode(link)) return null
    await updateLinkVersionCode(id, link.activeVersionId, draft)
    await commit()
    return { savedVersion: true }
  }

  async function toggle(id: string, enabled: boolean) {
    await setLinkEnabled(id, enabled)
    await commit()
  }

  async function setBidirectional(id: string, value: boolean) {
    await setLinkBidirectional(id, value)
    await commit()
  }

  async function rename(id: string, title: string) {
    const next = title.trim()
    if (!next) return
    await renameLink(id, next)
    await commit()
  }

  async function remove(id: string) {
    abort() // stop an in-flight generation this editor instance may be running
    await deleteLink(id)
    linkLogs.remove(id) // drop the deleted link's log bucket (#50)
    await commit()
  }

  return {
    links,
    load,
    linksFor,
    get,
    findBetween,
    create,
    generate,
    generateTitle,
    restore,
    saveCode,
    updateCurrent,
    toggle,
    setBidirectional,
    rename,
    remove,
    cancel: abort,
    generating,
    streamedCode,
    error
  }
}

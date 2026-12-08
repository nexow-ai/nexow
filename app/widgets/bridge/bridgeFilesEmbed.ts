// ctx.files and ctx.embed — the host half of a widget's own uploaded files and of
// the media/web/camera/PC/phone/file overlays it can ask the host to show. One per
// bridge (per running iframe); useWidgetBridge merges `handlers` into its dispatch
// map and exposes postFilesChanged/dropFiles to its host.
import { resolveCameraEmbed, resolveFileEmbed, resolveMediaEmbed, resolvePcEmbed, resolvePhoneEmbed, resolveWebEmbed, type EmbeddedMedia } from '~/widgets/embedMedia'
import {
  assetDisplayPath,
  assetFiles,
  assetKindOf,
  assetPathFor,
  fileExtension,
  findAsset,
  isAssetPointerPath,
  type AssetPointer,
  type WidgetAsset
} from '~/widgets/assets'
import { AssetStoreError, assetBytes, assetUrl, isFrameLoadableUrl, putAsset } from '~/widgets/assetStore'
import { commitAssetChange } from '~/widgets/assetCommit'
import { deliverDownload } from '~/widgets/fileDownload'
import type { useWebEmbedAccess } from '~/composables/widgets/useWebEmbedAccess'
import type { useSiteLaunchQuota } from '~/composables/widgets/useSiteLaunchQuota'
import {
  fileEntry,
  postJson,
  resolveCameraParams,
  resolveEmbedParams,
  resolvePcParams,
  savePointerPath,
  type BridgeContext,
  type BridgeHandlers,
  type EmbedRequestMessage,
  type FilesRequestMessage,
  type WebEmbedCheckResponse
} from '~/widgets/bridge/helpers'

export function createBridgeFilesEmbed(ctx: BridgeContext, deps: {
  /** The web-embed plan gate (see ~/billing/webEmbedTiers). */
  webAccess: ReturnType<typeof useWebEmbedAccess>
  /** The one-free-website allowance a link click may have minted for THIS widget. */
  siteQuota: ReturnType<typeof useSiteLaunchQuota>
}) {
  const { opts, post } = ctx
  const { webAccess, siteQuota } = deps
  // The toast ctx.files.download may raise, in the app's language. Read once, here in
  // setup; tests without a Nuxt app fall back to English.
  const i18n = (() => {
    try {
      return tryUseNuxtApp()?.$i18n as { t: (key: string, named?: Record<string, unknown>) => string } | undefined
    } catch {
      return undefined
    }
  })()

  // ---- ctx.files (sandbox v44) --------------------------------------------------------
  // The widget's own uploaded files (~/widgets/assets). Paths are resolved against the tree
  // this frame is RUNNING; every write goes through ~/widgets/assetCommit on the running
  // version, and only where the host says writes are allowed (the owner's dashboard).
  function filesWriteRefusal(): string | null {
    return opts.filesWritable?.() ? null : 'ctx.files can only add or change files on the widget owner\'s own dashboard.'
  }

  async function addFilesToWidget(list: File[]): Promise<ReturnType<typeof fileEntry>[]> {
    const put: { path: string; pointer: AssetPointer }[] = []
    const tree = opts.files()
    for (const file of list) {
      const pointer = await putAsset(file, { name: file.name })
      const sameName = assetFiles(tree).find((x) => x.pointer.name === pointer.name)
      put.push({ path: sameName?.path ?? assetPathFor(pointer.name, pointer.ext, pointer.sha256), pointer })
    }
    if (!put.length) return []
    const result = await commitAssetChange(opts.widgetId(), { put })
    if (!result.files) {
      // Already there byte for byte (a re-pick): report them as they are.
      if (!result.error?.includes('nothing to save')) throw new Error(result.error ?? 'ctx.files: the files could not be added.')
    }
    const after = result.files ?? tree
    return put.flatMap((p) => {
      const a = findAsset(after, p.path)
      return a ? [fileEntry(a)] : []
    })
  }

  function handleFilesRequest(m: FilesRequestMessage) {
    const reqId = m.reqId
    const method = typeof m.method === 'string' ? m.method : ''
    const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
    const reply = (result: unknown, transfer?: Transferable[]) => post({ type: 'files:response', reqId, result }, transfer)
    const need = (p: unknown): WidgetAsset => {
      const path = typeof p === 'string' ? p.trim().replace(/^\.?\//, '') : ''
      const a = path ? findAsset(opts.files(), path) : null
      if (!a) {
        const have = assetFiles(opts.files()).map((x) => x.displayPath)
        throw new Error(`ctx.files: this widget has no file at "${path}".${have.length ? ` It has: ${have.join(', ')}.` : ''}`)
      }
      return a
    }
    Promise.resolve()
      .then(async () => {
        switch (method) {
          case 'list':
            return reply(assetFiles(opts.files()).map(fileEntry))
          case 'url': {
            const a = need(params.path)
            const url = await assetUrl(a.pointer)
            if (url && isFrameLoadableUrl(url)) return reply({ url })
            // A device copy (privacy mode) is a blob: URL of THIS origin, which the opaque
            // sandbox can't load — hand it the bytes and let it make its own.
            const bytes = await assetBytes(a.pointer)
            return reply({ bytes, mime: a.pointer.mime }, [bytes])
          }
          case 'read': {
            const a = need(params.path)
            const bytes = await assetBytes(a.pointer)
            return reply({ bytes, mime: a.pointer.mime, name: a.pointer.name }, [bytes])
          }
          case 'content': {
            // The file's data as JSON (rows / text) — parsed here, where the viewers'
            // parsers already live. The File widget emits it to its wires.
            const a = need(params.path)
            const { fileContent } = await import('~/files/fileContent')
            return reply(await fileContent(a.pointer, await assetBytes(a.pointer)))
          }
          case 'open': {
            const a = need(params.path)
            if (!opts.onOpenFile) throw new Error('ctx.files.open is not available here.')
            opts.onOpenFile(a.displayPath, params.edit === true)
            return reply(true)
          }
          case 'add': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const list = Array.isArray(params.files) ? params.files.filter((f): f is File => f instanceof Blob && typeof (f as File).name === 'string') : []
            const usable = list.filter((f) => !!assetKindOf(f))
            if (list.length && !usable.length) throw new Error('ctx.files.pick: a widget holds images, video, audio, PDF, Word, Excel and text files.')
            return reply(await addFilesToWidget(usable))
          }
          case 'save': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const blob = params.blob instanceof Blob ? params.blob : null
            if (!blob) throw new Error('ctx.files.save needs the file contents (a Blob, ArrayBuffer or string).')
            const pointerPath = savePointerPath(typeof params.path === 'string' ? params.path : '')
            if (!isAssetPointerPath(pointerPath)) {
              throw new Error(`ctx.files.save: "${params.path}" must end in a file type a widget holds (.png, .jpg, .mp4, .pdf, .docx, .xlsx, .csv, …).`)
            }
            const display = assetDisplayPath(pointerPath)
            const ext = fileExtension(display)!
            const name = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : display.split('/').pop()!
            const pointer = await putAsset(blob, { name, ext })
            const result = await commitAssetChange(opts.widgetId(), { put: [{ path: pointerPath, pointer }] })
            if (!result.files && !result.error?.includes('nothing to save')) throw new Error(result.error ?? 'ctx.files.save failed.')
            const a = findAsset(result.files ?? opts.files(), pointerPath)
            return reply(a ? fileEntry(a) : { path: display, name, kind: pointer.kind, mime: pointer.mime, size: pointer.size })
          }
          case 'download': {
            // Anyone running the widget may save what it made — owner or not: the file
            // goes to THEIR device, nothing is written to the widget (~/widgets/fileDownload).
            const blob = params.blob instanceof Blob ? params.blob : null
            if (!blob) throw new Error('ctx.files.download needs the file contents (a Blob, ArrayBuffer, typed array or string).')
            // The builder's run_js console (repl): nothing is on screen and nobody
            // clicked, so check the file and say what WOULD be saved, without saving it.
            if (opts.mode?.() === 'repl') {
              return reply({ saved: false, offered: false, dryRun: true, name: typeof params.name === 'string' ? params.name : '', size: blob.size, type: blob.type })
            }
            const how = await deliverDownload(blob, params.name, { t: i18n ? (k, n) => i18n.t(k, n ?? {}) : undefined })
            return reply({ saved: how === 'saved', offered: how === 'offered' })
          }
          case 'remove': {
            const refusal = filesWriteRefusal()
            if (refusal) throw new Error(refusal)
            const a = need(params.path)
            const result = await commitAssetChange(opts.widgetId(), { remove: [a.path] })
            if (!result.files) throw new Error(result.error ?? 'ctx.files.remove failed.')
            return reply(true)
          }
          case 'dropTarget':
            opts.onFilesDropTarget?.(params.on === true)
            return reply(true)
          default:
            throw new Error(`Unknown ctx.files method: ${method}`)
        }
      })
      .catch((err) => {
        post({ type: 'files:response', reqId, error: err instanceof AssetStoreError || err instanceof Error ? err.message : String(err) })
      })
  }

  /** Tell the frame its files changed (ctx.files.onChange). */
  function postFilesChanged() {
    post({ type: 'files:changed', files: assetFiles(opts.files()).map(fileEntry) })
  }

  /** Files were dropped on this widget: add them, then tell the frame (ctx.files.onDrop). */
  async function dropFiles(list: File[]): Promise<void> {
    const refusal = filesWriteRefusal()
    if (refusal) throw new Error(refusal)
    const added = await addFilesToWidget(list.filter((f) => !!assetKindOf(f)))
    if (added.length) post({ type: 'files:dropped', files: added })
  }

  function postEmbedResponse(reqId: unknown, result: unknown, error?: unknown) {
    post({ type: 'embed:response', reqId, ...(error === undefined ? { result } : { error }) })
  }

  async function resolveCheckedWebEmbed(params: { url: string; title?: string }): Promise<EmbeddedMedia> {
    // The paid rung starts here, not at the buttons inside MediaEmbed: `ctx.embed.web`
    // is a door of its own, and a widget asking for a page is the same product as the
    // Insert web dialog asking for one. Media and camera embeds are deliberately NOT
    // gated — a chart with a YouTube explainer in it is not the feature being sold.
    // ...except for a widget holding the one free link-launch grant. That taste is
    // minted before creation (useSiteLaunchQuota) precisely so it can be honoured
    // here instead of landing the user a widget that only says "upgrade".
    // A refusal read before the plan has loaded is the boot default ('free') talking:
    // wait for the real plan once, then decide. Without this a paying account's web
    // widgets render "needs Lite" at boot and keep saying it.
    const entitled = () => webAccess.allows('insert') || siteQuota.granted(opts.widgetId())
    if (!entitled()) await webAccess.ready?.()
    if (!entitled()) throw new Error(webAccess.lockedMessage('insert'))
    const media = resolveWebEmbed(params.url, params)
    try {
      if (typeof window === 'undefined' || typeof fetch !== 'function') return media
      const check = await postJson<WebEmbedCheckResponse>('/api/embeds/web/check', { url: media.url })
      // The server followed the redirects for us, so `finalUrl` is a SECOND
      // untrusted URL and has to clear the same gate the original did —
      // otherwise a page that 302s to our own origin walks straight past
      // resolveWebEmbed above and still gets an allow-same-origin frame. A
      // refusal keeps the URL we already validated rather than failing the embed.
      let url = media.url
      if (typeof check.finalUrl === 'string' && check.finalUrl) {
        try {
          url = resolveWebEmbed(check.finalUrl, params).url
        } catch {
          url = media.url
        }
      }
      return {
        ...media,
        url,
        ...(check.embeddable === false && check.block ? { blocked: check.block } : {})
      }
    } catch (err) {
      console.warn('[nexow] web embed preflight failed; falling back to browser iframe', err)
      return media
    }
  }

  function handleEmbedRequest(m: EmbedRequestMessage) {
    if (m.method === 'media' || m.method === 'web' || m.method === 'camera' || m.method === 'pc' || m.method === 'phone' || m.method === 'file') {
      Promise.resolve()
        .then(async () => {
          const media =
            // One of the widget's own files, checked against the tree it is running —
            // the overlay (FileEmbed.vue) re-reads the pointer from the live tree, so the
            // path is all the sandbox gets to name.
            m.method === 'file' ? resolveFileEmbed(m.params, opts.files())
            : m.method === 'pc' ? resolvePcEmbed(resolvePcParams(m.params))
            : m.method === 'camera' ? resolveCameraEmbed(resolveCameraParams(m.params))
            // No gate and no server call here: the overlay itself asks the server for
            // a session, and THAT is where ownership and the plan are checked.
            : m.method === 'phone' ? resolvePhoneEmbed((m.params ?? {}) as { id?: unknown; title?: unknown })
            : m.method === 'web' ? (
                opts.inertEmbeds?.()
                  ? (() => {
                      const params = resolveEmbedParams(m.params)
                      return resolveWebEmbed(params.url, params)
                    })()
                  : await resolveCheckedWebEmbed(resolveEmbedParams(m.params))
              )
            : (() => {
                const params = resolveEmbedParams(m.params)
                return resolveMediaEmbed(params.url, params)
              })()
          opts.onEmbed(media)
          return media
        })
        .then((result) => postEmbedResponse(m.reqId, result))
        .catch((err) => {
          opts.onEmbed(null)
          postEmbedResponse(m.reqId, null, String(err?.message ?? err))
        })
      return
    }
    if (m.method === 'clear') {
      opts.onEmbed(null)
      postEmbedResponse(m.reqId, true)
      return
    }
    postEmbedResponse(m.reqId, null, `Unknown embed method: ${m.method}`)
  }

  const handlers: Pick<BridgeHandlers, 'embed:request' | 'files:request'> = {
    'embed:request'(m) {
      handleEmbedRequest(m)
    },
    'files:request'(m) {
      handleFilesRequest(m)
    }
  }

  return { handlers, postFilesChanged, dropFiles }
}

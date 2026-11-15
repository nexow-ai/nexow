// The second pass over rendered docs, in the browser: what plain HTML cannot say.
//
//  - `assets/…` pictures and videos (~/widgets/docsMedia): the markdown names the widget's own
//    file; the bytes are behind a pointer and reached through the asset store (a signed URL,
//    a public copy, or this device's IndexedDB in privacy mode). A video referenced with image
//    syntax becomes a <video>.
//  - ```mermaid blocks: drawn by mermaid, loaded only when a doc has one (it is a large
//    library, and most docs never need it). `securityLevel: 'strict'` — mermaid sanitizes its
//    own labels and refuses click handlers; the SVG is inserted AFTER the doc sanitizer, which
//    strips every <svg> by design.
//
// Both run on the live DOM the v-html produced, and run again whenever it is replaced.

import type { WidgetFile } from '~/widgets/files'
import { docAssetKind, docAssetRef } from '~/widgets/docsMedia'

/** Resolve every `assets/…` image / video / link in `root` against `files`. */
export async function enhanceDocMedia(root: HTMLElement, files: readonly WidgetFile[]): Promise<void> {
  const targets = [...root.querySelectorAll<HTMLElement>('img[src], a[href]')]
    .map((el) => ({ el, ref: docAssetRef(el.getAttribute(el.tagName === 'A' ? 'href' : 'src')) }))
    .filter((t): t is { el: HTMLElement; ref: string } => !!t.ref)
  if (!targets.length) return
  const [{ findAsset }, { assetUrl, posterUrl }] = await Promise.all([
    import('~/widgets/assets'),
    import('~/widgets/assetStore')
  ])
  await Promise.all(targets.map(async ({ el, ref }) => {
    const asset = findAsset(files, ref)
    if (!asset) {
      el.classList.add('md-asset-missing')
      return
    }
    const url = await assetUrl(asset.pointer).catch(() => null)
    if (!url || !el.isConnected) {
      el.classList.add('md-asset-missing')
      return
    }
    if (el.tagName === 'A') {
      el.setAttribute('href', url)
      return
    }
    if (docAssetKind(ref) === 'video') {
      const video = document.createElement('video')
      video.src = url
      video.controls = true
      video.playsInline = true
      video.preload = 'metadata'
      video.className = 'md-video'
      const alt = el.getAttribute('alt')
      if (alt) video.setAttribute('aria-label', alt)
      const poster = await posterUrl(asset.pointer).catch(() => null)
      if (poster) video.poster = poster
      el.replaceWith(video)
      return
    }
    el.setAttribute('src', url)
    el.setAttribute('loading', 'lazy')
  }))
}

type Mermaid = typeof import('mermaid')['default']
let mermaidPromise: Promise<Mermaid> | null = null
let renderSeq = 0

function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import('mermaid').then((m) => m.default).catch((err) => {
    mermaidPromise = null
    throw err
  })
  return mermaidPromise
}

/** The diagram sources in `root`: our own placeholder, or marked's plain fence (SSR). */
function mermaidBlocks(root: HTMLElement): Array<{ host: HTMLElement; source: string }> {
  const out: Array<{ host: HTMLElement; source: string }> = []
  root.querySelectorAll<HTMLElement>('.md-mermaid:not([data-drawn])').forEach((host) => {
    out.push({ host, source: host.querySelector('code')?.textContent ?? '' })
  })
  root.querySelectorAll<HTMLElement>('pre > code.language-mermaid').forEach((code) => {
    const pre = code.parentElement!
    if (pre.closest('.md-mermaid')) return
    const host = document.createElement('div')
    host.className = 'md-mermaid'
    pre.replaceWith(host)
    host.appendChild(pre)
    out.push({ host, source: code.textContent ?? '' })
  })
  return out.filter((b) => b.source.trim())
}

/** Draw every ```mermaid block in `root`. A diagram that does not parse keeps its source. */
export async function renderMermaidBlocks(root: HTMLElement, opts: { dark: boolean; errorLabel?: string }): Promise<void> {
  const blocks = mermaidBlocks(root)
  if (!blocks.length) return
  let mermaid: Mermaid
  try {
    mermaid = await loadMermaid()
  } catch {
    return // offline / chunk failed: the source stays readable
  }
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: opts.dark ? 'dark' : 'default',
    fontFamily: 'inherit'
  })
  for (const { host, source } of blocks) {
    if (!host.isConnected) continue
    const id = `md-mermaid-${++renderSeq}`
    try {
      const { svg } = await mermaid.render(id, source)
      if (!host.isConnected) continue
      host.innerHTML = svg
      host.dataset.drawn = '1'
    } catch {
      host.dataset.drawn = 'error'
      if (opts.errorLabel) host.dataset.error = opts.errorLabel
      host.classList.add('md-mermaid--error')
      // mermaid leaves its error graphic in the body on a parse failure.
      document.getElementById(`d${id}`)?.remove()
      document.getElementById(id)?.remove()
    }
  }
}

// Pictures and videos inside a widget's docs — pure, so the renderer, the editor, the save
// planner and the paid-listing preview all read a reference the same way.
//
// A doc refers to a file of its own widget by the path the user sees in the tree:
//
//   ![The board](assets/board.png)        ![Walkthrough](assets/demo.mp4)
//
// The bytes live behind a POINTER file (`assets/board.png.json`, ~/widgets/assets), never in
// the markdown — so the docs stay plain text that diffs, searches and travels with every
// existing hop, and the same file can be the widget's own ctx.files asset. A `.mp4`/`.webm`
// reference written with image syntax is a video: markdown has no video syntax, and this is
// the convention GitHub and most renderers follow.

import { ASSET_TYPES, type AssetKind } from '~/widgets/assets'

/** `assets/…` (optionally `./assets/…`), no scheme, no traversal. */
const ASSET_REF_RE = /^(?:\.\/)?(assets\/[^\s?#"'<>()\\]+)(?:[?#][^\s"'<>()]*)?$/i

/** The tree path a doc link/image points at (`assets/board.png`), or null when it is not a
 *  reference to one of the widget's own files. */
export function docAssetRef(src: string | null | undefined): string | null {
  if (!src) return null
  const m = ASSET_REF_RE.exec(src.trim())
  if (!m) return null
  const path = m[1]!
  if (path.split('/').some((seg) => seg === '..' || seg === '.' || !seg)) return null
  return path
}

/** What kind of file a reference names, by its extension (image / video / …), or null. */
export function docAssetKind(path: string): AssetKind | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return null
  return ASSET_TYPES[path.slice(dot + 1).toLowerCase()]?.kind ?? null
}

/** Markdown link/image targets: `](target)` or `](target "title")`. */
const MD_TARGET_RE = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g

/** Every `assets/…` file a doc refers to, in first-seen order, de-duplicated. */
export function docAssetRefs(markdown: string): string[] {
  const seen = new Set<string>()
  for (const m of markdown.matchAll(MD_TARGET_RE)) {
    const ref = docAssetRef(m[1])
    if (ref) seen.add(ref)
  }
  return [...seen]
}

/**
 * The markdown an EDITOR can show: every `assets/…` target swapped for a URL the browser can
 * load (`urlFor`), plus the map that undoes it. A target with no URL stays as it is.
 */
export function toEditorMarkdown(
  markdown: string,
  urlFor: (path: string) => string | null | undefined
): { markdown: string; urls: Map<string, string> } {
  const urls = new Map<string, string>()
  const out = markdown.replace(MD_TARGET_RE, (whole, target: string) => {
    const ref = docAssetRef(target)
    if (!ref) return whole
    const url = urlFor(ref)
    if (!url) return whole
    urls.set(url, ref)
    return whole.replace(target, url)
  })
  return { markdown: out, urls }
}

/** Undo toEditorMarkdown: every URL it handed out goes back to its `assets/…` path, so what
 *  is SAVED never holds a signed, expiring or device-only URL. */
export function fromEditorMarkdown(markdown: string, urls: ReadonlyMap<string, string>): string {
  let out = markdown
  // Longest first: a URL that is a prefix of another must not eat it.
  for (const [url, path] of [...urls].sort((a, b) => b[0].length - a[0].length)) {
    if (url) out = out.split(url).join(path)
  }
  return out
}

/** Is a fenced block's language a mermaid diagram? */
export function isMermaidLang(lang: string | null | undefined): boolean {
  return (lang ?? '').trim().toLowerCase() === 'mermaid'
}

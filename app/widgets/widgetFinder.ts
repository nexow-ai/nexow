// Finding a widget by what the reader remembers of it — the web twin of the
// phone's library search (nexow-mobile lib/src/features/widgets/library_search.dart).
//
// People type the way they speak: "meteo" for "Météo", "cours btc" for
// "Bitcoin — cours", a few letters of a word half remembered. So the match
// folds case and accents, takes every word of the query on its own, and
// accepts a word that only starts — or only appears as letters in order,
// within one word — in the title, ranked below a real word match.
//
// Pure: the finder hands the workspaces in, hits come out with where each
// widget lives, so the caller can take the reader to it.

export interface FinderWorkspace {
  id: string
  name: string
  dashboards: { id: string, name: string, widgets: { id: string, title: string }[] }[]
}

export interface FinderHit {
  widgetId: string
  title: string
  workspaceId: string
  dashboardId: string
  /** "Screen 2 · Personal": where it is, in the reader's words. */
  location: string
  score: number
}

const ACCENTS: Record<string, string> = {
  à: 'a', á: 'a', â: 'a', ã: 'a', ä: 'a', å: 'a', æ: 'ae', ç: 'c', è: 'e', é: 'e',
  ê: 'e', ë: 'e', ì: 'i', í: 'i', î: 'i', ï: 'i', ñ: 'n', ò: 'o', ó: 'o', ô: 'o',
  õ: 'o', ö: 'o', ø: 'o', œ: 'oe', ù: 'u', ú: 'u', û: 'u', ü: 'u', ý: 'y', ÿ: 'y',
  ß: 'ss'
}

/** Lower case, accents off, punctuation turned to spaces. */
export function foldForSearch(text: string): string {
  let out = ''
  for (const ch of text.toLowerCase()) {
    const folded = ACCENTS[ch]
    if (folded) out += folded
    else if (/[\p{L}\p{N}]/u.test(ch)) out += ch
    else out += ' '
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Every letter of [word] in [text], in order: "mto" in "meteo". */
function inOrder(word: string, text: string): boolean {
  let i = 0
  for (const ch of text) if (i < word.length && ch === word[i]) i++
  return i === word.length
}

function score(words: string[], title: string, place: string): number {
  const titleWords = title.split(' ')
  const placeWords = place.split(' ')
  let total = 0
  for (const word of words) {
    let best = 0
    if (title === word) best = 12
    else if (title.startsWith(word)) best = 10
    else if (titleWords.includes(word)) best = 9
    else if (titleWords.some((w) => w.startsWith(word))) best = 7
    else if (title.includes(word)) best = 5
    else if (placeWords.some((w) => w.startsWith(word))) best = 2
    else if (word.length >= 3 && titleWords.some((w) => w.startsWith(word[0]!) && inOrder(word, w))) best = 1
    if (best === 0) return 0
    total += best
  }
  return total
}

/** Every widget of [workspaces], with where it lives. */
export function finderEntries(workspaces: FinderWorkspace[]): Omit<FinderHit, 'score'>[] {
  const seen = new Set<string>()
  const out: Omit<FinderHit, 'score'>[] = []
  for (const ws of workspaces) {
    for (const d of ws.dashboards) {
      for (const w of d.widgets) {
        if (seen.has(w.id)) continue
        seen.add(w.id)
        out.push({
          widgetId: w.id,
          title: w.title?.trim() || 'Untitled widget',
          workspaceId: ws.id,
          dashboardId: d.id,
          location: `${d.name} · ${ws.name}`
        })
      }
    }
  }
  return out
}

/** The widgets matching [query], best first. */
export function searchWidgets(workspaces: FinderWorkspace[], query: string, limit = 50): FinderHit[] {
  const words = foldForSearch(query).split(' ').filter(Boolean)
  if (!words.length) return []
  const hits: FinderHit[] = []
  for (const entry of finderEntries(workspaces)) {
    const s = score(words, foldForSearch(entry.title), foldForSearch(entry.location))
    if (s > 0) hits.push({ ...entry, score: s })
  }
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
  return hits.slice(0, limit)
}

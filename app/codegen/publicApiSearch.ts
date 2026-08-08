// Search + result formatting for the `search_public_apis` tool — the retrieval half
// of the Public APIs directory.
//
// Why this exists: the directory holds ~700 keyless https APIs, which is far too much
// to inject (the JSON alone is ~154KB), so the prompt carries only the 47 CATEGORY
// names and their counts. That leaves the model guessing which category owns its
// topic before it can call get_venue_doc — and topics rarely map cleanly onto
// "Animals" / "Science" / "Environment" ("tide times" is in none of the obvious
// ones). This searches name AND description across every category at once, so the
// model finds the entry instead of guessing where it lives.
//
// Kept pure and Nuxt-free, exactly like probe.ts, because all THREE executors format
// results through it (Nitro generate route, widgets:build sweep, BYOK in-browser) and
// what the model reads must never depend on which mode built the widget.

import type { PublicApi } from '~/connections/publicApiDirectory'

/** Result cap. The point is to name candidates, not to page the directory back —
 *  a wide query like "data" matches hundreds and the model only needs a shortlist
 *  it can then probe. Overflow is reported as a count so it knows to narrow. */
export const MAX_API_SEARCH_RESULTS = 12

/** Case-insensitive match over name AND description — the description is where the
 *  intent words live ("holidays", "tide", "exchange rates"), so a name-only search
 *  would miss most of what the model asks for. Mirrors filterPublicApis()'s rule so
 *  the tool and the composer's picker never disagree about what matches. */
export function searchPublicApis(apis: PublicApi[], query: string): PublicApi[] {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return []
  return apis.filter(
    (api) =>
      api.name.toLocaleLowerCase().includes(q) || api.description.toLocaleLowerCase().includes(q)
  )
}

/**
 * Render matches for the model. Every line carries the docs link and says out loud
 * that it is NOT an endpoint — the single most damaging way this tool could backfire
 * is the model treating a homepage URL as a callable API, which is exactly the
 * "invented endpoint" failure probe_url exists to catch.
 */
export function formatApiSearchResults(query: string, matches: PublicApi[]): string {
  if (!matches.length) {
    return (
      `No keyless API in the directory matches "${query}". Try one broader word (the search covers ` +
      'name and description only), or move down the DATA SOURCE ladder: wikidata for structured ' +
      'facts about almost any entity, web search if available, then clearly-labelled sample data.'
    )
  }
  const shown = matches.slice(0, MAX_API_SEARCH_RESULTS)
  const lines = shown.map((a) => `- ${a.name} [${a.category}] — ${a.description} Docs: ${a.url}`)
  const overflow =
    matches.length > shown.length
      ? `\n\n(${matches.length - shown.length} more match "${query}" — narrow the query if none of these fit.)`
      : ''
  return (
    `${matches.length} keyless https API${matches.length === 1 ? '' : 's'} match "${query}"` +
    `${matches.length > shown.length ? `, showing ${shown.length}` : ''}:\n` +
    lines.join('\n') +
    overflow +
    '\n\nThese links are DOCUMENTATION pages, not endpoints. Derive the endpoint from the docs ' +
    '(read them with web search if it is enabled), then confirm it with probe_url before writing ' +
    'code against it. All of them are keyless: call them at runtime with ctx.data.http({ url }).'
  )
}

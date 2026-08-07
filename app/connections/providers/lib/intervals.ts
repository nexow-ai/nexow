// Shared interval resolution for venues whose chart API supports only a fixed
// set of bar sizes.
//
// THE BUG THIS REPLACES. Every one of these adapters resolved an interval as
// `MAP[interval] ?? MAP[default]` — so an interval the venue does not offer was
// silently swapped for the default and CHARTED ANYWAY. Asking BitMEX for `4h`
// drew 1-MINUTE bars; Coinbase / Kraken / Deribit / Rithmic quietly served 1h.
// The widget rendered a plausible chart at the wrong resolution with no error,
// so nothing looked broken — the axis just lied. Wrong data presented
// confidently is worse than a failed call, so an unsupported interval now
// throws and names what the venue actually supports.
//
// An ABSENT interval is not an error: it means "use the venue's default", which
// is how every ctx.data.history() call without an explicit interval arrives.

/**
 * Resolve `interval` against a venue's supported map.
 *
 * @param interval  Requested interval; empty/undefined selects `defaultKey`.
 * @param map       Supported intervals → whatever the venue needs (token, seconds, spec).
 * @param defaultKey Key used when no interval is requested. Must exist in `map`.
 * @param venue     Venue name, for the error message.
 * @throws when a NON-EMPTY interval is not in `map`.
 */
export function resolveInterval<T>(
  interval: string | undefined,
  map: Record<string, T>,
  defaultKey: string,
  venue: string
): T {
  const key = (interval || '').trim() || defaultKey
  const hit = map[key]
  if (hit === undefined) {
    throw new Error(
      `${venue} does not support the '${key}' interval — use one of: ${Object.keys(map).join(', ')}`
    )
  }
  return hit
}

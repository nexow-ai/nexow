// Cache pre-warm for a widget chat turn — a no-op on the platform since AI runs on
// OpenRouter. The pre-warm wrote Anthropic's prompt cache with a `max_tokens: 0` call,
// and OpenRouter does not honour 0: it generates (and bills) an answer instead. The turn
// itself still caches its prefix (cache_control passes through for Claude), it just
// starts cold. Kept so older clients and the mobile app get an answer, not a 404.
//
// A private Claude key still pre-warms, from the browser (useWidgetAI.prewarm).

export default defineEventHandler(() => ({ usage: null }))

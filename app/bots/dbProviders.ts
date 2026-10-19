// Databases a bot may WRITE its signals into (the `db` delivery target).
//
// The mirror image of accountProviders.ts: that list says which venues a bot may
// READ a private account from, this one says which databases it may append rows
// to. Both share the same trade-off — a cloud bot has no browser tab, so using a
// keyed connection means its credentials are stored server-side (encrypted, in
// bot_connections) rather than only in the browser.
//
// Only databases with a server-side transport belong here: Postgres (the `pg`
// driver over cloudflare:sockets) and ClickHouse (its HTTP interface). Qdrant is
// deliberately absent — writing a point needs an embedding vector, which a
// signal payload doesn't have.
//
// IMPORTANT: the widget-facing query proxies (/api/connections/postgres,
// /api/connections/clickhouse) stay strictly read-only. The bot sink is a
// SEPARATE server-only path that builds its own parameterized INSERT from a
// validated table identifier — no caller-supplied SQL ever reaches it. See
// server/utils/widgetApps/connectionSink.ts.

export const CLOUD_DB_PROVIDER_IDS = ['postgres', 'clickhouse'] as const

export type CloudDbProvider = (typeof CLOUD_DB_PROVIDER_IDS)[number]

/** Whether a venue id can be used as a bot's database sink. */
export function isCloudDbProvider(id: string): id is CloudDbProvider {
  return (CLOUD_DB_PROVIDER_IDS as readonly string[]).includes(id)
}

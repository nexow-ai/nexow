// Reactive layer over the connector store. Holds every saved connection (keyed by
// its unique id) and the add/remove flow. A venue can hold MANY connections — a
// demo and a live account, several sub-accounts — so lookups go through
// connectionsForVenue / defaultConnectionForVenue rather than a per-venue key.
// Shared app-wide via useState so the header, the catalog UI and every widget
// runtime see the same connections.

import { PROVIDERS, PROVIDER_LIST, type ProviderConnection } from '~/connections'
import {
  defaultConnectionLabel,
  toRuntimeConn,
  type Connection,
  type ConnectionAccount,
  type ConnectionEnv,
  type ConnectionScope
} from '~/connections/connectionTypes'
import { deleteConnectionById, listConnections, saveConnection, resetConnectionSecretsCache } from '~/connections/connectionDb'
import { isCloudMode } from '~/sync/mode'
import { vaultCacheHydrated } from '~/sync/vaultCache'
import { getVenue, venueMatchesQuery } from '~/connections/connectionCatalog'
import { listDocs, loadBrief } from '~/connections/connectionDocs'
import type { GenProvider } from '~/codegen/widgetPrompt'

/** Form input for adding a connection: credentials (incl. apiKey) + structure. */
export interface AddConnectionInput {
  credentials: Record<string, string>
  environment?: ConnectionEnv
  scope?: ConnectionScope
  label?: string
}

type AddConnectionErrorCode = 'duplicateLabel' | 'duplicateApiKey'

export class AddConnectionError extends Error {
  code: AddConnectionErrorCode
  params: Record<string, string>

  constructor(code: AddConnectionErrorCode, message: string, params: Record<string, string>) {
    super(message)
    this.name = 'AddConnectionError'
    this.code = code
    this.params = params
  }
}

export function isAddConnectionError(error: unknown): error is AddConnectionError {
  return (
    error instanceof AddConnectionError
    || (
      !!error
      && typeof error === 'object'
      && (error as { name?: unknown }).name === 'AddConnectionError'
      && typeof (error as { code?: unknown }).code === 'string'
    )
  )
}

function normalizedConnectionLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function normalizedCredential(value: string | undefined): string {
  return (value ?? '').trim()
}

/** In-flight listing shared by every useConnections() caller in this tab. */
let _loading: Promise<void> | null = null
/**
 * Where a listing comes from instead of this browser's own store. Null — the
 * web — reads the local/cloud driver; the mobile widget frame sets a source that
 * asks the worker for its widget's connections (~/connections/mobileConnections),
 * since the frame has no cookie session to hydrate a vault cache with.
 */
let _source: (() => Promise<Connection[]>) | null = null
/** Bumped by reloadFromStorage; a listing from an older generation discards its
 *  result rather than racing the fresher one it was superseded by. */
let _loadGen = 0

export function useConnections() {
  // connectionId -> connection. Reactive and global.
  const connections = useState<Record<string, Connection>>('nexow:connections', () => ({}))
  const loaded = useState<boolean>('nexow:connections:loaded', () => false)

  async function ensureLoaded() {
    if (loaded.value || !import.meta.client) return
    // Single-flight: several panels/widgets calling this at once (or a remote apply
    // landing mid-open) must share one listing, not race each other's assignment.
    if (!_loading) _loading = doLoad().finally(() => { _loading = null })
    return _loading
  }

  /**
   * Read every listing from [source] instead of this browser's store — the
   * mobile frame's one call. Retires whatever was loaded or in flight: the boot
   * plugins may already have listed an EMPTY local store before the frame mounted,
   * and `loaded` true over that would answer "nothing connected" for the rest of
   * the page's life. Null restores the browser's own driver.
   */
  function useSource(source: (() => Promise<Connection[]>) | null): void {
    _source = source
    _loadGen++
    _loading = null
    loaded.value = false
  }

  async function doLoad(): Promise<void> {
    const gen = _loadGen
    const source = _source
    const all = source ? await source() : await listConnections()
    if (gen !== _loadGen) return
    // A cloud listing whose vault fetch FAILED comes back with empty credentials
    // (listing degrades rather than throwing — see cloudListConnections). Writing
    // that over a connection this tab already holds credentials for would break a
    // working venue on one flaky request, which is exactly what a phone on a weak
    // link produces. Keep what we have and leave `loaded` false so the next call
    // retries the vault. A source answers joined records or throws — never a
    // degraded list.
    const degraded = !source && isCloudMode() && !vaultCacheHydrated()
    const map: Record<string, Connection> = {}
    for (const c of all) {
      const prev = degraded && !Object.keys(c.credentials).length ? connections.value[c.id] : undefined
      // Carrying the previous credentials over also RETIRES the driver's
      // `credentialsUnavailable` marker: this tab can still reach the venue, so
      // leaving the flag set would block a connection that demonstrably works.
      map[c.id] = prev && Object.keys(prev.credentials).length
        ? { ...c, credentials: prev.credentials, credentialsUnavailable: false }
        : c
    }
    connections.value = map
    loaded.value = !degraded
  }

  /** All connections for a venue, oldest first (the first is the default). */
  function connectionsForVenue(venueId: string): Connection[] {
    return Object.values(connections.value)
      .filter((c) => c.venueId === venueId)
      .sort((a, b) => a.connectedAt - b.connectedAt)
  }

  /** The connection used when a request for this venue names no specific account. */
  function defaultConnectionForVenue(venueId: string): Connection | null {
    return connectionsForVenue(venueId)[0] ?? null
  }

  /** A venue is "connected" if it is keyless (binance) or has ≥1 connection. */
  function isVenueConnected(venueId: string): boolean {
    const provider = PROVIDERS[venueId]
    if (provider && !provider.requiresKey) return true
    return connectionsForVenue(venueId).length > 0
  }
  // Back-compat alias (some callers/tests still say isConnected).
  const isConnected = isVenueConnected

  /**
   * Resolve a venue to the runtime connection view a provider adapter expects,
   * honouring an explicit connectionId/account or falling back to the venue's
   * default. Returns null when the venue has no stored connection (keyless venues
   * legitimately resolve to null — the adapter ignores `conn`).
   */
  function runtimeConnFor(
    venueId: string,
    opts?: { connectionId?: string; account?: string }
  ): ProviderConnection | null {
    const list = connectionsForVenue(venueId)
    if (!list.length) return null
    let chosen: Connection | undefined
    let accountId: string | undefined
    if (opts?.connectionId) chosen = list.find((c) => c.id === opts.connectionId)
    // An `account` may name a sub-account on any connection (by id or label); if
    // so it pins both the connection AND the account. Falls back to a connection
    // whose own label matches (back-compat with the old one-account model).
    if (opts?.account) {
      if (!chosen) {
        for (const c of list) {
          const acc = c.accounts?.find((a) => a.id === opts.account || a.label === opts.account)
          if (acc) {
            chosen = c
            accountId = acc.id
            break
          }
        }
        if (!chosen) chosen = list.find((c) => c.label === opts.account)
      } else {
        const acc = chosen.accounts?.find((a) => a.id === opts.account || a.label === opts.account)
        if (acc) accountId = acc.id
      }
    }
    chosen ??= list[0]
    return chosen ? toRuntimeConn(chosen, accountId) : null
  }

  /** Validate (if the venue supports it), persist, and add to reactive state. */
  async function addConnection(venueId: string, input: AddConnectionInput): Promise<Connection> {
    const provider = PROVIDERS[venueId]
    if (!provider) throw new Error(`Venue not available yet: ${venueId}`)
    await ensureLoaded()

    const credentials: Record<string, string> = { ...input.credentials }
    // Trim at the persistence boundary so stray whitespace from a paste never
    // reaches validation or storage — a trailing space silently breaks the key.
    if (credentials.apiKey != null) credentials.apiKey = credentials.apiKey.trim()
    const venueName = getVenue(venueId)?.name ?? provider.name ?? venueId
    const existing = connectionsForVenue(venueId)
    const apiKey = normalizedCredential(credentials.apiKey)
    if (apiKey && existing.some((c) => normalizedCredential(c.credentials.apiKey) === apiKey)) {
      throw new AddConnectionError(
        'duplicateApiKey',
        `This API key is already saved for ${venueName}.`,
        { venue: venueName }
      )
    }

    const requestedLabel = input.label?.trim() ?? ''
    function assertUniqueLabel(candidate: string) {
      const normalized = normalizedConnectionLabel(candidate)
      if (!normalized) return
      if (existing.some((c) => normalizedConnectionLabel(c.label) === normalized)) {
        throw new AddConnectionError(
          'duplicateLabel',
          `A connection named "${candidate}" already exists for ${venueName}.`,
          { label: candidate, venue: venueName }
        )
      }
    }
    assertUniqueLabel(requestedLabel)

    let environment: ConnectionEnv = input.environment ?? null
    let accounts: ConnectionAccount[] | undefined
    let defaultAccountId: string | undefined

    if (provider.validate) {
      // Provider validators speak the legacy meta view: environment as
      // 'practice'|'live'. They discover every account the credential reaches.
      const meta: Record<string, string> = { ...credentials }
      if (environment) meta.environment = environment === 'demo' ? 'practice' : 'live'
      const resolved = await provider.validate({ apiKey: credentials.apiKey ?? '', meta })
      if (resolved.accounts?.length) {
        accounts = resolved.accounts
        defaultAccountId = resolved.accounts[0]!.id
      }
      if (resolved.environment) environment = resolved.environment === 'live' ? 'live' : 'demo'
    }
    // accountId is structured (lives on accounts[]); never a stored credential.
    delete credentials.accountId
    const connectionLabel = requestedLabel || defaultConnectionLabel(venueId, environment)
    assertUniqueLabel(connectionLabel)

    const conn: Connection = {
      id: crypto.randomUUID(),
      venueId,
      label: connectionLabel,
      environment,
      scope: input.scope ?? provider.scopes?.[0] ?? 'both',
      credentials,
      accounts,
      defaultAccountId,
      status: 'active',
      connectedAt: Date.now()
    }
    await saveConnection(conn)
    connections.value = { ...connections.value, [conn.id]: conn }
    return conn
  }

  /** Patch an existing connection (e.g. relabel) and persist. */
  async function updateConnection(id: string, patch: Partial<Connection>): Promise<void> {
    const current = connections.value[id]
    if (!current) return
    const next: Connection = { ...current, ...patch, id: current.id }
    await saveConnection(next)
    connections.value = { ...connections.value, [id]: next }
  }

  async function removeConnection(id: string): Promise<void> {
    await deleteConnectionById(id)
    const next = { ...connections.value }
    delete next[id]
    connections.value = next
  }

  /**
   * Re-read connections from storage after an account switch or a remote
   * 'connection' doc change. In cloud mode this also drops the tab's vault cache so
   * credentials re-fetch for the (possibly new) account.
   *
   * `keepSecretsCache` is for the remote-change path, where the caller has ALREADY
   * refreshed the vault in place (refreshVaultCache): dropping the cache there would
   * only re-open the empty-credentials window the refresh exists to avoid.
   */
  /**
   * App Lock: drop every decrypted credential from the live store, synchronously,
   * keeping the connections themselves listed.
   *
   * reloadFromStorage() cannot do this job in EITHER mode, which is why this exists:
   *  - privacy mode: the local listing parks on the unlock gate (openSecret waits by
   *    design), and `connections` is only reassigned after that await — so the
   *    plaintext it is meant to drop would survive the whole locked period;
   *  - cloud mode: a locked listing is `degraded` (the vault never hydrates), and
   *    doLoad's degraded branch deliberately carries the PREVIOUS credentials over
   *    and clears `credentialsUnavailable` — the anti-flap rule that stops one bad
   *    request breaking a working venue. Locking is not a bad request, so going
   *    through doLoad would hand the credentials straight back.
   *
   * Leaving them LISTED but credential-less is the same state a degraded cloud
   * listing produces, so the widget bridge refuses venue calls through the existing
   * `credentialsUnavailable` path instead of a lock-specific one.
   */
  function stripCredentialsForLock(): void {
    const map: Record<string, Connection> = {}
    for (const [id, c] of Object.entries(connections.value)) {
      map[id] = { ...c, credentials: {}, credentialsUnavailable: true }
    }
    connections.value = map
    // Retire any listing already on the wire — it read the vault before the lock,
    // and a privacy-mode one is parked on the gate and will wake up post-unlock
    // holding pre-lock plaintext.
    _loadGen++
    _loading = null
  }

  async function reloadFromStorage(opts?: { keepSecretsCache?: boolean }): Promise<void> {
    if (isCloudMode() && !opts?.keepSecretsCache) resetConnectionSecretsCache()
    // Retire any listing already on the wire: it read the cache BEFORE the change
    // we're reloading for, so joining it would answer with pre-change data.
    _loadGen++
    _loading = null
    loaded.value = false
    await ensureLoaded()
  }

  /**
   * Provider capability cards with live connection status, for the codegen prompt
   * + UI. Every field is derived from the registry adapter (capabilities from which
   * methods exist, symbol/interval spec from `provider.spec`) so the model-facing
   * card can never drift from runtime behaviour. The `brief` is attached later, per
   * connected venue, by connectedVenueBriefs().
   *
   * WHY OPEN-DATA SERVICES ARE HERE NOW. This used to drop EVERY `kind: 'service'`
   * venue, on the reasoning that service venues are browser tools with no data
   * capability card. That was true when the only services were Browserbase and
   * friends — but the open-data wave put weather, ECB FX rates, World Bank
   * indicators, live earthquakes, Wikipedia, public holidays, geocoding, flight
   * tracking and the ~700-API Public APIs directory behind the same `kind`. All of
   * them are KEYLESS and reachable from a widget through ctx.data.http(), and all
   * of them were invisible to the builder: ask for a weather dashboard and the
   * model had no idea Open-Meteo was one call away, so it invented demo data or
   * refused. The filter now turns on what a widget can actually CALL rather than
   * on `kind`:
   *   - keyless service  -> included, advertising the `http` capability (its
   *                         description carries the exact public URL to fetch);
   *   - KEYED service    -> still excluded by default, because ctx.data.http()
   *                         attaches no credentials (see
   *                         server/api/connections/http.post.ts), so a widget
   *                         genuinely cannot call a keyed service venue with no
   *                         OTHER capability, even when the user has connected
   *                         it. Advertising those would only produce code that
   *                         401s.
   *   - KEYED + `scrape`  -> the one exception, and only once CONNECTED (unlike
   *                         custom_api below, which is generic/self-describing
   *                         and useful to show even unconnected): Firecrawl's
   *                         `scrape` method is a real, wired capability
   *                         (ctx.data.scrape(), see server/api/connections/
   *                         firecrawl.post.ts) — the exact case this comment used
   *                         to warn about before it existed.
   *   - KEYED + `restGet` -> same shape as `scrape`, only once CONNECTED. FRED /
   *                         NASA / Guardian / Data.gov / OpenAQ used to be pure
   *                         openDataProvider() shims with no way to attach a
   *                         credential (the exact case above warns about) —
   *                         they're now venueRestProvider() connectors with
   *                         their own server proxy (server/utils/
   *                         simpleKeyedProxy.ts) that attaches the key
   *                         server-side, so ctx.data.venueGet() genuinely works
   *                         once connected.
   */
  function providerInfo(): GenProvider[] {
    return PROVIDER_LIST.filter((p) => {
      // A service venue with no typed capability of its own (Browserbase: browser
      // sessions, not data) serves nothing to a widget until it needs an unmet key
      // — advertise it only when keyless (open-data services). A service venue
      // that DOES expose a typed capability (custom_api's restCustomApi) is useful
      // once connected, so it's advertised regardless of requiresKey.
      if (getVenue(p.id)?.kind !== 'service') return true
      if (p.restCustomApi) return true
      // A scraping or venue-REST venue (Firecrawl; FRED/NASA/Guardian/Data.gov/
      // OpenAQ) is only useful once the user has actually connected it — unlike
      // custom_api, ctx.data.scrape()/venueGet() genuinely cannot run without a
      // stored key, so advertising it while disconnected would produce the exact
      // "code that 401s" outcome this filter otherwise guards against.
      if (p.scrape && isVenueConnected(p.id)) return true
      if (p.restGet && isVenueConnected(p.id)) return true
      return p.requiresKey === false
    }).map((p) => {
      // Open-data services throw from fetchHistory/subscribe by construction
      // (providers/lib/openData.ts and lib/venueRest.ts), so they must NOT
      // advertise candle `data` — that is what would send the model to
      // ctx.data.history() for the weather. custom_api is ALSO a service venue
      // but is not "open data" in that sense (it's keyed, per-connection, and
      // has its own typed capability) — excluded here so it gets the
      // `customApi` capability below instead of `http`.
      const openData = getVenue(p.id)?.kind === 'service' && !p.restCustomApi && !p.scrape
      return {
        id: p.id,
        name: p.name,
        connected: isVenueConnected(p.id),
        // isVenueConnected() folds "keyless" into "connected" on purpose (see its
        // comment) — which loses exactly the fact the builder needs to advise on
        // keys, since a keyless venue's placeOrder still 401s without one. Carry
        // the stored-credential half separately so the card can say which is which.
        credentialed: connectionsForVenue(p.id).length > 0,
        description: p.description,
        requiresKey: p.requiresKey,
        // A query-/vector-/sheet-capable venue is a DATABASE (kind=db) and a
        // feed-capable one is a SOCIAL venue (kind=social) — they serve SQL results
        // / vector points / spreadsheet rows / a posts feed, not candles — so they
        // do NOT advertise the candle `data` capability. Same reasoning for a
        // custom API / scraping connection: neither has a fetchHistory/subscribe of
        // its own either.
        capabilities: {
          data: !p.query && !p.vectorSearch && !p.fetchSheet && !p.fetchFeed && !openData && !p.restCustomApi && !p.scrape,
          account: !!p.fetchAccount,
          trading: !!p.placeOrder,
          query: !!p.query,
          vector: !!p.vectorSearch,
          sheet: !!p.fetchSheet,
          social: !!p.fetchFeed,
          // Coexist with candle `data`: an options-reference / economy venue still charts.
          options: !!p.fetchOptionsChain,
          economy: !!p.fetchEconomic,
          rest: !!p.restGet,
          // Once a keyed service venue has a real restGet (venueGet works via
          // its own proxy), stop also advertising the keyless http capability
          // for it — ctx.data.http() would still 401 without the key attached,
          // and offering both would give the model two doors to the same venue
          // where one silently fails. Keyless open-data venues (Open-Meteo, …)
          // are unaffected: they have no restGet, so this is a no-op for them.
          http: openData && !p.restGet,
          customApi: !!p.restCustomApi,
          scrape: !!p.scrape
        },
        environments: p.environments?.map((e) => e.value) ?? [],
        multiAccount: !!p.multiAccount,
        spec: p.spec
      }
    })
  }

  /**
   * Short per-venue docs for venues with a stored connection, to seed the codegen
   * context. Capped per venue (see loadBrief); venues without a summary doc are
   * skipped, and the deep reference tree is never loaded here.
   *
   * When `relevantTo` (the prompt + code being generated) is given, a venue's brief
   * is attached only if that text plausibly targets it — the always-on capability
   * card already covers every connected venue, so this just keeps the heavy API
   * notes out of unrelated requests. Omit `relevantTo` to load every brief.
   */
  /**
   * Every venue the model is told is CONNECTED — stored connections PLUS keyless venues.
   *
   * The two halves used to disagree, and the disagreement was exactly the keyless set.
   * `isVenueConnected` (and therefore providerInfo, and therefore the prompt's "Connected
   * data connections (prefer these)" list) treats a keyless venue as connected, because it
   * is: binance, kraken, bitmex, deribit, kalshi and polymarket need no credential. But
   * briefs and reference docs were attached by walking `connections` — STORED credential
   * rows — which a keyless venue never has. So the model was told "you are connected to
   * Binance, prefer it" while being given no API brief and an EMPTY doc index for it: with
   * no docs, one-shot generation passes `tools: []` and every get_venue_doc call in chat
   * answers "Choose one of: (none)". It flew blind on precisely the venues that work with
   * zero setup — the ones a new user is most likely to ask for.
   */
  function connectedVenueIds(relevantTo?: string): string[] {
    const seen = new Set<string>()
    const ids: string[] = []
    const consider = (venueId: string) => {
      if (seen.has(venueId)) return
      seen.add(venueId)
      // The Public APIs directory is exempt from the relevance gate: it is the
      // universal fallback (~700 keyless APIs across ~45 categories), and the
      // request wordings that NEED it are exactly the ones no keyword list can
      // anticipate — "tide times", "ISS position", "random cocktail". Its brief
      // is the how-to-call-one primer and its doc index is just category paths,
      // so the always-on cost is small and the alternative (the model inventing
      // an endpoint blind) is the top cause of dead widgets.
      if (relevantTo !== undefined && venueId !== 'public_apis' && !venueMatchesQuery(venueId, relevantTo)) return
      ids.push(venueId)
    }
    for (const conn of Object.values(connections.value)) consider(conn.venueId)
    for (const [venueId, provider] of Object.entries(PROVIDERS)) {
      if (provider && !provider.requiresKey) consider(venueId)
    }
    return ids
  }

  async function connectedVenueBriefs(relevantTo?: string): Promise<{ id: string; brief: string }[]> {
    return venueBriefs(connectedVenueIds(relevantTo))
  }

  /**
   * Briefs for an EXPLICIT venue list, connected or not — what the widget chat's
   * connections picker pins to a conversation. Keyless venues (public market data,
   * no credential) never appear in `connections`, so the connected-only path above
   * can't reach them at all; this is the one that can.
   */
  async function venueBriefs(venueIds: string[]): Promise<{ id: string; brief: string }[]> {
    const out: { id: string; brief: string }[] = []
    const seen = new Set<string>()
    for (const venueId of venueIds) {
      if (seen.has(venueId)) continue
      seen.add(venueId)
      const docPath = getVenue(venueId)?.docs?.[0]
      if (!docPath) continue
      const brief = await loadBrief(docPath, 3000)
      if (brief) out.push({ id: venueId, brief })
    }
    return out
  }

  /**
   * Doc INDEX for connected venues: the deep reference paths the model may pull on
   * demand via the get_venue_doc tool (the brief is already injected; this exposes
   * the rest of each venue's docs tree). A venue's tree is everything under its
   * brief's top folder (docs[0] -> 'oanda/...'). Scoped like the briefs: when
   * `relevantTo` is given, only venues the prompt plausibly targets are included,
   * so a crypto prompt never lists OANDA's v20 tree.
   */
  function connectedVenueDocs(relevantTo?: string): { id: string; name: string; paths: string[] }[] {
    // Same set as the briefs — keyless venues included (see connectedVenueIds).
    return venueDocs(connectedVenueIds(relevantTo))
  }

  /** Doc index for an EXPLICIT venue list (see venueBriefs) — the reference trees
   *  the model may pull via get_venue_doc for the connections pinned to a chat. */
  function venueDocs(venueIds: string[]): { id: string; name: string; paths: string[] }[] {
    const all = listDocs()
    const out: { id: string; name: string; paths: string[] }[] = []
    const seen = new Set<string>()
    for (const venueId of venueIds) {
      if (seen.has(venueId)) continue
      seen.add(venueId)
      const venue = getVenue(venueId)
      const root = venue?.docs?.[0]?.split('/')[0]
      if (!venue || !root) continue
      const paths = all.filter((p) => p.startsWith(`${root}/`))
      if (paths.length) out.push({ id: venueId, name: venue.name, paths })
    }
    return out
  }

  return {
    connections,
    ensureLoaded,
    connectionsForVenue,
    defaultConnectionForVenue,
    isVenueConnected,
    isConnected,
    runtimeConnFor,
    addConnection,
    updateConnection,
    removeConnection,
    providerInfo,
    connectedVenueBriefs,
    connectedVenueDocs,
    venueBriefs,
    venueDocs,
    reloadFromStorage,
    stripCredentialsForLock,
    useSource
  }
}

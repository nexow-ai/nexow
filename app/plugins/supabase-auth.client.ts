// Client-side auth lifecycle glue — and, since the cloud-default rewrite, the boot
// orchestrator.
//
// The @nuxtjs/supabase module restores the cookie session before user plugins run;
// this plugin reacts to the sign-in / sign-out transitions to (a) load the profile
// row, (b) resolve the account's storage mode and run the cloud boot (legacy
// migration → hydration → realtime feed), (c) drive the auth-wall boot state,
// (d) handle the password-recovery deep link, and (e) register the active account
// in the on-device multi-account registry (see useAccounts).
//
// The dashboard requires a session (useAppBoot gates pages/index.vue): 'wall' shows
// the full-screen auth surface, 'hydrating' holds the splash until the account's
// cloud data is in memory, 'ready' mounts the workspace.

import { notify } from '~/utils/notify'
import { isWidgetAppRoute } from '~/widgets/pwa/contract'
import { ACCOUNT_SWITCH_TOAST_ID, isAccountSwitchInProgress } from '~/composables/account/useAccounts'
import { bootState, setBootState, setBootRetry, useAppBoot } from '~/composables/account/useAppBoot'
import { onSecondFactorCleared } from '~/composables/account/useMfa'
import { liveUid, setSyncSession } from '~/sync/session'
import { setStorageMode, type StorageMode } from '~/sync/mode'
import { installLocalMirrorReplication } from '~/sync/localMirror'
import {
  hydrateDeferredCollections,
  hydrateFromCloud,
  HydrationSuperseded,
  startDocFeed,
  stopDocFeed,
  teardownCloudReplication,
  registerCollectionApplier,
  registerSettingsApplier
} from '~/sync/replicator'
import { startBootTrace, type BootTrace } from '~/sync/bootTrace'
import { bootStage, touchBootActivity, withDeadline } from '~/sync/bootProgress'
import { whenBootWidgetsSettled } from '~/widgets/bootGate'
import { primePostersSoon } from '~/widgets/posters'
import { migrateLegacyIfNeeded } from '~/sync/migrateLegacy'
import { whenAppUnlocked } from '~/utils/security/appLockGate'
import { resetVaultSecretsCache, syncVaultNow } from '~/sync/vaultCache'
import { META_VAULT_REV_DOC_ID } from '~/sync/docTypes'
import { cacheHas } from '~/sync/cache'
import { flushOutbox } from '~/sync/outbox'
import {
  reloadPersistedBooleanState,
  reloadPersistedStringState
} from '~/composables/ui-chrome/usePersistedState'
import { reloadDockPrefs } from '~/composables/ui-chrome/useDock'
import { reloadCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { reloadWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import { reloadUiZoom } from '~/composables/settings/useUiZoom'
import { DEFAULT_COPILOT_MODEL, isCopilotModel } from '~/copilot/copilotContract'

// privacyMode / rehydrateWorkspace / useDashboards are imported DYNAMICALLY below:
// each statically pulls a huge slice of the app graph (backup → every store;
// rehydrate → every composable), and a static edge here puts that slice into every
// plugin boot — which pushed small nuxt-env test suites past the 120s setupNuxt
// hook budget on cold transforms. The dynamic imports land on the rare paths that
// need them (re-boots, remote privacy activation), not on first paint.

/** How long the PKCE ?code= exchange may keep the splash up before falling back to
 *  the wall (a dead code param must not brick the boot). */
const PKCE_SETTLE_TIMEOUT_MS = 8_000
const PANEL_SETTING_KEYS = ['nexow-panels-hidden', 'nexow-panel-button-labels'] as const

export default defineNuxtPlugin((nuxtApp) => {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const session = useSupabaseSession()
  const { loadProfile, profile } = useAuth()
  const { open, openAuth } = useAuthModal()
  const aiProvider = useAiProviderPrompt()
  const accounts = useAccounts()
  const toast = useToast()

  // The replication layer's auth surface (uid()/liveUid() gate every network call).
  setSyncSession(client, user)

  // Capture the recovery marker before anything rewrites the URL. Cleared after the
  // first sign-in it gates — a later sign-out/sign-in in the same tab session must
  // boot normally, not re-open the set-password step.
  let wantsReset =
    import.meta.client && new URLSearchParams(window.location.search).get('mode') === 'reset'

  // A provider bounce that ended in refusal or failure comes back with ?error=…
  // and no ?code= (e.g. the user cancelled on Google's consent screen). Say so
  // and strip the params — otherwise the boot lands on the wall silently with
  // the error still in the URL.
  if (import.meta.client) {
    const params = new URLSearchParams(window.location.search)
    const oauthError = params.get('error')
    if (oauthError) {
      const i18n = nuxtApp.$i18n as { t?: (key: string) => string } | undefined
      notify({
        level: 'error',
        title: i18n?.t?.('account.auth.oauthFailed') ?? 'Sign-in was cancelled or did not complete.',
        description: params.get('error_description') ?? undefined,
        duration: 0
      })
      cleanUrl()
    }
  }

  // A PKCE exchange in flight (?code=…) means "signed in, just not settled yet" —
  // hold the splash instead of flashing the wall mid-exchange.
  let pendingExchange =
    import.meta.client && new URLSearchParams(window.location.search).has('code')
  let exchangeTimer: ReturnType<typeof setTimeout> | null = null
  if (pendingExchange) {
    exchangeTimer = setTimeout(() => {
      pendingExchange = false
      // Session cookie can exist before claims populate — don't wall on a live session.
      if (!user.value && !session.value) {
        // The ?code= exchange never settled: the link is invalid, expired or already
        // used. Say so instead of silently landing on the wall — the person just
        // clicked an email link and needs to know why nothing happened.
        cleanUrl()
        const i18n = nuxtApp.$i18n as { t?: (key: string) => string } | undefined
        notify({
          level: 'error',
          title: i18n?.t?.('account.auth.linkExpired') ?? 'This sign-in link is invalid or has expired. Please sign in again.',
          duration: 0
        })
        setBootState('wall')
      }
    }, PKCE_SETTLE_TIMEOUT_MS)
  }

  /**
   * Does this fresh session still owe a second factor?
   *
   * Never blocks the boot on the answer: an unreachable auth server must not strand
   * someone on a code prompt they may not even owe, so a failure here reads as "no".
   * The teeth are server-side anyway — the vault step-up refuses an aal1 session on
   * its own, whatever the browser believes.
   */
  function owesSecondFactor(): Promise<boolean> {
    // runWithContext for the same reason bootWithContext needs it: this runs inside
    // a `loadProfile().then(...)` continuation, where the Nuxt context is gone —
    // and useMfa reaches for useSupabaseClient().
    return nuxtApp.runWithContext(async () => {
      try {
        const mfa = useMfa()
        await mfa.refresh()
        return mfa.needsChallenge.value
      } catch {
        return false
      }
    })
  }

  /**
   * Run a chain nothing is awaiting, and keep its failures local.
   *
   * Auth work is almost all fire-and-forget: it hangs off watchers and event handlers
   * that cannot await, so a rejection has no call site to surface at and escapes as an
   * unhandled rejection — a console error nobody can attribute in the browser, and a
   * failed exit code with no failing test under vitest. Logging with the name of the
   * step that broke is strictly more than an escaped promise ever told anyone.
   */
  /** The automations migration (chunk + composables), under the Nuxt context the
   *  detached continuation has lost. */
  async function migrateAutomations(): Promise<void> {
    const { runAutomationsMigration } = await import('~/composables/widgets/useAutomationsMigration')
    await nuxtApp.runWithContext(() => runAutomationsMigration())
  }

  function detached(run: () => Promise<unknown> | undefined, what: string): void {
    try {
      void Promise.resolve(run()).catch((e: unknown) => {
        console.warn(`[nexow] ${what} failed`, e)
      })
    } catch (e) {
      // A synchronous throw before the promise even exists.
      console.warn(`[nexow] ${what} failed`, e)
    }
  }

  /** Re-populate useSupabaseUser when a live session briefly lost its claims ref. */
  function recoverClaimsFromSession(): void {
    detached(() => client.auth.getClaims().then(async ({ data }) => {
      if (data?.claims && !user.value) {
        user.value = data.claims
        return
      }
      // getClaims can lag; seed a minimal identity from the auth user so boot
      // can proceed instead of bouncing wall→hydrate (splash restart).
      // useSupabaseSession is typed as Omit<Session, 'user'> (claims-first API).
      if (user.value) return
      const { data: sessionData } = await client.auth.getSession()
      const authUser = sessionData.session?.user
      if (authUser?.id && !user.value) {
        user.value = {
          sub: authUser.id,
          email: authUser.email
        } as NonNullable<typeof user.value>
      }
    }), 'recovering claims from the session')
  }

  /** Show the auth wall only when there is truly no session (not a claims flicker). */
  function wallIfSignedOut(): void {
    if (user.value || session.value || pendingExchange) return
    detached(() => client.auth.getSession().then(({ data }) => {
      if (user.value || pendingExchange) return
      if (data.session) {
        session.value = data.session
        recoverClaimsFromSession()
        return
      }
      setBootState('wall')
    }), 'checking the session before showing the auth wall')
  }

  function reloadJsonLocalState(key: string, fallback: Record<string, boolean> = {}) {
    const state = useState<Record<string, boolean>>(key, () => fallback)
    try {
      const saved = localStorage.getItem(key)
      state.value = saved ? (JSON.parse(saved) as Record<string, boolean>) : fallback
    } catch {
      state.value = fallback
    }
  }

  function reloadBooleanLocalState(key: string, fallback = false) {
    const state = useState<boolean>(key, () => fallback)
    try {
      const saved = localStorage.getItem(key)
      state.value = saved != null ? saved === 'true' : fallback
    } catch {
      state.value = fallback
    }
  }

  function capturePanelSettings(): [string, string][] {
    const captured: [string, string][] = []
    for (const key of PANEL_SETTING_KEYS) {
      const value = localStorage.getItem(key)
      if (value != null) captured.push([key, value])
    }
    return captured
  }

  async function backfillMissingPanelSettings(captured: [string, string][]) {
    let wrote = false
    for (const [key, value] of captured) {
      if (cacheHas('settings', key)) continue
      localStorage.setItem(key, value)
      wrote = true
    }
    if (wrote) await flushOutbox()
  }

  // Remote settings docs applied by the replicator: re-read the stores whose keys
  // changed so another device's theme/shortcut/toolbar/AI edits land live.
  //
  // Every key here is already replicated (SETTINGS_DOC_KEYS) and already mirrored
  // into localStorage by writeSettingsMirror before this runs — what's left is
  // pulling the new value into the in-memory singleton that actually renders it.
  // A key without an entry below still syncs; it just takes effect on next boot.
  //
  // Deliberately NOT re-applied live: 'nexow-copilot-tab', 'nexow-copilot-active',
  // 'nexow-copilot-tabs', 'nexow-active-workspace' and 'nexow-active-screen'. They
  // replicate (so a fresh device/tab opens where you left off) but yanking the panel's
  // tab, its open threads, the active conversation, or the on-screen workspace out from
  // under someone because another device moved is hostile, not helpful.
  registerSettingsApplier((keys) => {
    const has = (k: string) => keys.includes(k)
    try {
      if (has('nexow-panels-hidden')) reloadJsonLocalState('nexow-panels-hidden')
      if (has('nexow-panel-button-labels')) reloadBooleanLocalState('nexow-panel-button-labels', false)
      // Panel behaviour (Settings → General) + the rail's auto-hide. Same defaults
      // the owning composables seed with — a reload that guessed differently would
      // flip the toggle on the receiving device.
      if (has('nexow-panels-switcher')) reloadPersistedBooleanState('nexow-panels-switcher', true)
      if (has('nexow-panels-overlay')) reloadPersistedBooleanState('nexow-panels-overlay', false)
      if (has('nexow-panels-resizable')) reloadPersistedBooleanState('nexow-panels-resizable', true)
      if (has('nexow-panels-same-size')) reloadPersistedBooleanState('nexow-panels-same-size', false)
      if (has('nexow-workspace-rail-autohide')) reloadBooleanLocalState('nexow-workspace-rail-autohide', false)
      // The dock's five keys land as separate docs but share one reload (it re-reads
      // all of them), so a customize-menu change that touches two keys costs one pass.
      if (keys.some((k) => k.startsWith('nexow-dock-'))) reloadDockPrefs()
      if (has('nexow-toolbar-hidden')) reloadJsonLocalState('nexow-toolbar-hidden')
      if (has('nexow-toolbar-tray-visible')) reloadPersistedBooleanState('nexow-toolbar-tray-visible', true)
      // Toolbar tray POSITION is device-local (phone bottom vs desktop panel edge) —
      // never re-applied from a peer. Visibility/hidden-actions above still sync.
      if (has('nexow-header-autohide')) reloadBooleanLocalState('nexow-header-autohide', false)
      if (has('nexow-resize-neighbors')) reloadPersistedBooleanState('nexow-resize-neighbors', true)
      if (has('nexow-url-sync')) reloadPersistedBooleanState('nexow-url-sync', true)
      if (has('nexow-share-performance')) reloadPersistedBooleanState('nexow-share-performance', true)
      if (has('nexow-tips-enabled')) reloadPersistedBooleanState('nexow-tips-enabled', true)
      if (has('nexow-ui-zoom')) reloadUiZoom()
      if (has('nexow-widget-chat-prefs')) reloadWidgetChatPrefs()
      if (has('nexow-copilot-prefs')) reloadCopilotPrefs()
      if (has('nexow-copilot-crt')) reloadPersistedBooleanState('nexow-copilot-crt', true)
      if (has('nexow-copilot-model')) {
        reloadPersistedStringState('nexow-copilot-model', DEFAULT_COPILOT_MODEL, isCopilotModel)
      }
      if (keys.some((k) => k.startsWith('nexow-appearance'))) {
        useAppearance().reloadPrefsFromStorage()
      }
      // A peer created/renamed/deleted a custom panel — its per-key records were
      // just mirrored into localStorage; re-list them into the live registry.
      if (keys.some((k) => k.startsWith('nexow-custom-panel-'))) {
        useCustomPanels().reload()
      }
      if (has('nexow-shortcut-overrides')) {
        useShortcutConfig().reloadFromStorage()
      }
      if (has('nexow-ai-mode') || has('nexow-ai-model')) {
        // Mode/model are localStorage prefs — the vault didn't move, so don't drop
        // it. A reset here would blank the shared cache (every connection's
        // credentials, not just the BYOK key) for a full round trip over a
        // preference change. The vault-rev marker owns secret freshness.
        useApiKey().reloadFromStorage({ keepSecretsCache: true })
      }
      if (has('nexow-locale')) {
        const locale = localStorage.getItem('nexow-locale')
        if (locale) {
          detached(
            () => (nuxtApp.$i18n as { setLocale?: (l: string) => Promise<void> })?.setLocale?.(locale),
            'applying a locale changed on another device'
          )
        }
      }
    } catch {
      /* a failed live re-read self-heals on the next boot */
    }
  })

  /**
   * Another device saved or removed a secret. `user_secrets` has no realtime feed of
   * its own, so the signal arrives as the vault-rev marker doc — refresh the vault
   * cache in place, then hand the fresh plaintext to both consumers: connection
   * credentials and the BYOK Anthropic key. Without this an API key added on the
   * desktop is invisible on the phone until a full reload.
   *
   * syncVaultNow owns the refresh, the consumer reload (registered by the connections
   * applier plugin) and the retry — a dropped refresh here used to be logged and
   * forgotten, leaving the credential invisible until the next boot.
   */
  function applyRemoteVaultChange(): void {
    detached(() => syncVaultNow(), 'refreshing the vault after a remote change')
  }

  // Account-level bookkeeping docs. Two independent signals share the collection:
  //
  //  * privacy-mode propagation — another device activating privacy mode wipes the
  //    cloud rows and leaves a {mode:'local'} sentinel. This device must stop
  //    replicating IMMEDIATELY (its outbox would silently re-fill the cloud the user
  //    just emptied) and reboot into the profile-driven local path.
  //  * the vault-rev marker — a secret changed somewhere else.
  registerCollectionApplier('meta', (ids) => {
    detached(
      () => import('~/sync/privacyMode').then((m) => m.handleRemoteStorageMode(ids)),
      'applying a remote storage-mode change'
    )
    if (ids.includes(META_VAULT_REV_DOC_ID)) applyRemoteVaultChange()
  })

  // True once any bootForUser ran: a later boot lands on an app whose in-memory
  // singletons (useDashboards, connections, vault cache) still hold the PREVIOUS
  // hydration — retry after a failed switch, or a re-sign-in as a different user
  // via the sanctioned re-auth modal. Those boots must tear down and rehydrate.
  let bootedOnce = false
  /** Account id of the in-flight or last-finished boot — coalesces claims refreshes. */
  let bootedUid: string | null = null
  let bootInFlight: Promise<void> | null = null
  /** Bumped by every boot and by Try again, so a hung attempt cannot paint over
   *  the one that replaced it. */
  let bootToken = 0
  /** One automatic retry per visit to the error screen (radio woke up, tab thawed). */
  let autoRetried = false

  /**
   * Print the boot line once the first screen is genuinely up.
   *
   * 'mount' is the workspace painting under the splash; 'widgets' is what used to
   * happen AFTER the loading screen went away and was therefore missing from every
   * boot line — the sandboxed iframes building themselves a few at a time. Reporting
   * at the paint blamed the wrong step for a boot people experienced as much longer.
   */
  function reportTraceAfterWidgets(trace: BootTrace): void {
    void trace.afterPaint('mount')
      .then(() => whenBootWidgetsSettled())
      .then((gate) => {
        trace.mark(`widgets ${gate.done}/${gate.total}`)
        trace.report()
      })
  }

  /** The cloud boot: resolve mode → migrate legacy copies → hydrate → go live. */
  async function bootForUser(u: { sub?: string; id?: string }): Promise<void> {
    const uid = userId(u)
    if (!uid) return

    // Same account already live or hydrating — a JWT/claims refresh is not a new
    // sign-in. Re-running hydrate here unmounts the workspace and restarts the
    // splash (wall→hydrating restore), which reads as the page loading twice.
    if (bootedUid === uid && bootInFlight) return bootInFlight
    if (bootedUid === uid && ['ready', 'hydrating'].includes(bootState())) return

    const token = ++bootToken
    const rebooting = bootedOnce
    bootedOnce = true
    bootedUid = uid
    const current = () => token === bootToken

    // Occupy the in-flight slot BEFORE the first await. The body yields at
    // whenAppUnlocked (even when that promise is already resolved), and the error
    // screen can already be up in that gap — the splash hang clock, or Try again
    // on the previous attempt. Publishing the promise only after that await let a
    // retry clear a still-null bootInFlight and start a second hydration beside
    // this one. Coalesced callers wait on this same promise.
    let settle!: () => void
    const run = new Promise<void>((resolve) => { settle = resolve })
    bootInFlight = run
    if (!current()) {
      settle()
      return
    }

    setBootState('hydrating')

    const trace = startBootTrace()
    // The splash's progress bar from here on is this boot's own phases, not a timer
    // (see ~/sync/bootProgress). Reported at the START of each phase: the bar creeps
    // within a phase and steps between them, so the checkpoints mark entries.
    bootStage('auth', 0.4)
    const execute = (async () => {
      try {
        if (!current()) return
        // App Lock first: hydrating the account and mounting the workspace behind
        // the PIN glass is a long stretch of main-thread work under a keypad the
        // user is typing into — it made the pad stutter and freeze — and none of
        // it can be reached until the PIN lands. It is also the boot's only safe
        // order: migrateLegacyIfNeeded reads sealed stores, and openSecret() WAITS
        // on the vault gate, so a locked boot could park here indefinitely.
        // Resolves synchronously on any device without App Lock.
        await whenAppUnlocked()
        if (!current()) return
        bootStage('auth', 1)
        const prof = profile.value as { storage_mode?: string } | null
        if (!prof) {
          // FAIL CLOSED: a failed/empty profile read must never default to 'cloud' —
          // that would run the legacy migration and upload a privacy-mode account's
          // device-only workspace (credentials included) to Supabase. Error + retry
          // (which re-reads the profile) instead of guessing.
          throw new Error('Your account profile could not be loaded — check your connection and retry')
        }
        const mode = (prof.storage_mode ?? 'cloud') as StorageMode
        if (rebooting) {
          // Drop every trace of the previously-hydrated account before hydrating this
          // one: late persist debounces, replication state (queued writes were flushed
          // by whoever tore the old session down), and the plaintext vault cache.
          const { cancelWorkspacesPersist } = await import('~/composables/widgets/useDashboards')
          if (!current()) return
          cancelWorkspacesPersist()
          teardownCloudReplication()
          resetVaultSecretsCache()
        }
        // Singletons still hold the previous account's workspace on a re-boot — they
        // are re-read from the fresh mirrors/cache BEFORE mounting, or the first
        // persist would push the old account's blob into this account's rows.
        const rehydrate = async () => {
          const { rehydrateWorkspace } = await import('~/composables/account/rehydrateWorkspace')
          await rehydrateWorkspace()
        }
        if (mode === 'local') {
          // Privacy mode: the device IS the store — boot exactly like the old
          // local-first app. (The privacy flows manage banking/restores.)
          setStorageMode('local')
          if (rebooting) await rehydrate()
          if (!current()) return
          // Same reason as the cloud path below: the canvas grants its first mount
          // slots synchronously, so the boot posters have to be in memory before it
          // mounts, not after. Here the previews are on the device anyway — this only
          // moves the read in front of the race.
          await primePostersSoon()
          if (!current()) return
          bootStage('widgets', 0)
          setBootState('ready')
          reportTraceAfterWidgets(trace)
          // The device's stashed bots + local agents become app widgets on the
          // Automations screen (plan Part M3, privacy half: local records, nothing
          // deployed). Behind 'ready', never awaited; gated after its first run.
          detached(() => migrateAutomations(), 'migrating automations')
          return
        }
        // The layout row lives in its own table and the useDashboards chunk is
        // pure code — start both here, so they ride alongside the legacy probe AND
        // hydrateFromCloud's paged pull instead of queueing behind them. These were
        // serial round-trips under the splash for no ordering reason; adoption/
        // seeding still happens after hydration, inside startLayoutSync.
        // (fetchLayoutRowOnce never rejects, so an abandoned promise on a failed
        // hydration is inert.)
        //
        // Below the privacy-mode branch on purpose: a local-only account must not
        // reach for its cloud layout row at all.
        const layoutSyncMod = import('~/sync/layoutSync')
        const layoutRow = layoutSyncMod.then((m) => m.fetchLayoutRowOnce(uid))
        const dashboardsMod = import('~/composables/widgets/useDashboards')
        // A hydration failure below abandons these before they are awaited; mark
        // a chunk-load rejection handled so it cannot surface as an unhandled
        // rejection (the awaits further down still see and propagate it).
        layoutRow.catch(() => {})
        dashboardsMod.catch(() => {})
        // Legacy copies migrate while the store seams still read IndexedDB.
        setStorageMode('local')
        bootStage('migrate')
        await migrateLegacyIfNeeded()
        if (!current()) return
        trace.mark('migrate')
        bootStage('hydrate')
        setStorageMode('cloud')
        const panelSettings = !rebooting ? capturePanelSettings() : []
        installLocalMirrorReplication()
        const { rows, delta, offline } = await hydrateFromCloud({ stillCurrent: current })
        if (!current()) return
        trace.mark('hydrate')
        trace.detail(
          offline ? `${rows} docs, offline snapshot`
            : delta === undefined ? `${rows} docs`
              : `${rows} docs, snapshot + ${delta} changed`
        )
        bootStage('layout')
        if (panelSettings.length) await backfillMissingPanelSettings(panelSettings)
        if (!current()) return
        if (rebooting) await rehydrate()
        if (!current()) return
        startDocFeed(uid)
        // Layout: the dedicated workspace_layouts row is the source of truth for
        // signed-in cloud users — reconcile (remote wins, absent row seeded from
        // the device cache) and go live BEFORE the app is declared ready.
        {
          const { startLayoutSync } = await layoutSyncMod
          const { adoptWorkspacesBlob } = await import('~/sync/replicator')
          const { createDefaultState } = await dashboardsMod
          await startLayoutSync(uid, adoptWorkspacesBlob, createDefaultState, layoutRow)
        }
        if (!current()) return
        trace.mark('layout')
        bootStage('layout', 0.7)
        // The device's own copy of the widget previews, so every box on the canvas can
        // paint its last rendered still on the FIRST frame instead of a blank rectangle
        // (see ~/widgets/posters). It has to land before 'ready': the render queue
        // grants its first slots synchronously as the canvas mounts, so a read started
        // after this loses the race on exactly the widgets the user is looking at.
        // A local read of a bounded store is single-digit milliseconds; the ceiling
        // inside primePostersSoon is the safety net for a blocked or absent
        // IndexedDB, not the plan.
        await primePostersSoon()
        if (!current()) return
        trace.mark('posters')
        // The workspace is about to mount UNDER the splash, and the splash stays up
        // until its widgets have painted (~/widgets/bootGate). The last quarter of the
        // bar is that: "3 of 12 widgets".
        bootStage('widgets', 0)
        if (!current()) return
        setBootState('ready')
        reportTraceAfterWidgets(trace)
        // The rest of the account (previews, usage, notices, assistant transcripts)
        // streams in behind the mounted app — see DEFERRED_HYDRATION_COLLECTIONS.
        // Never awaited: nothing on the first frame reads any of it.
        detached(() => hydrateDeferredCollections(), 'loading previews, usage and notices')
        // The account's legacy bots and agents become app widgets on the Automations
        // screen and are deployed as backends (plan Part M3). After hydration AND
        // layout sync, so the records carry the account stamp and the placement lands
        // on the live workspace; behind 'ready' and never awaited — nothing on the
        // first frame reads it, and its gate makes every later boot a no-op.
        detached(() => migrateAutomations(), 'migrating automations')
      } catch (err) {
        // Try again (or a newer sign-in) already owns the boot. Painting this
        // attempt's error — or its late success — would clobber that.
        if (!current() || err instanceof HydrationSuperseded) return
        // An involuntary sign-out mid-hydration must land on the wall (a retry with
        // no user is inert); everything else surfaces the retryable error screen.
        if (!user.value && !session.value) setBootState('wall')
        else setBootState('error', err instanceof Error ? err.message : String(err))
      }
    })()

    try {
      await execute
    } finally {
      // A retry may already have published the replacement attempt into this slot.
      if (bootInFlight === run) bootInFlight = null
      settle()
    }
  }
  /** bootForUser runs in promise continuations (loadProfile().then, retry) where
   *  the Nuxt context is gone; the rehydrate chain it awaits calls composables.
   *  runWithContext restores the context for the whole async chain. */
  function bootWithContext(u: { sub?: string; id?: string }): Promise<void> {
    // An installed widget needs the session and nothing else, and everything after this
    // point is the workspace: migrate, hydrate, doc feed, layout, automations. The page
    // reads its own payload. Auth, the second-factor gate and token sealing all run before
    // this or outside it, and stay on.
    if (isWidgetAppRoute(window.location.pathname)) return Promise.resolve()
    return nuxtApp.runWithContext(() => bootForUser(u))
  }
  /**
   * Profile read for a boot. The first request of a cold mobile open often fails
   * (radio still waking, access token still refreshing) and `loadProfile` swallows
   * that into a null profile, which the boot then fail-closes into the error
   * screen. A short retry, and a deadline so a request that never answers cannot
   * hold the splash until the hang clock gives up.
   */
  async function loadProfileForBoot(stillCurrent: () => boolean = () => true): Promise<void> {
    const pauses = [0, 800, 2_000]
    for (let i = 0; i < pauses.length; i++) {
      // A newer boot (Try again, a sign-in that landed while this was waiting)
      // owns the profile read. Stop before the next pause and the next request;
      // an attempt already in flight still finishes, and its caller drops the result.
      if (!stillCurrent()) return
      const pause = pauses[i] ?? 0
      if (pause) await new Promise((r) => setTimeout(r, pause))
      if (!stillCurrent()) return
      touchBootActivity()
      try {
        await withDeadline((async () => {
          await liveUid()
          await loadProfile()
        })(), 12_000, 'profile timed out')
      } catch {
        /* next attempt, then the boot's own fail-closed profile check */
      }
      if (!stillCurrent()) return
      if (profile.value) return
    }
  }
  function retryBoot(): void {
    // Drop the in-flight attempt first. Otherwise Try again awaits the same hung
    // pull that the splash just gave up on, and the button does nothing.
    // The token bump is what stops that attempt: it may already be past the
    // point where we hold its promise, and nulling bootInFlight alone would let
    // it keep hydrating beside the retry. bootForUser publishes its promise
    // before the first await, so this clear always refers to the running one.
    bootToken++
    bootedUid = null
    bootInFlight = null
    const token = bootToken
    const u = user.value
    if (!u) {
      // A claims flicker isn't a sign-out: recover from the live session (which
      // re-triggers the boot via watch(user)) instead of walling a signed-in
      // user who hit "Try again" on the error screen.
      wallIfSignedOut()
      return
    }
    // Re-read the profile too: an unreadable profile row is itself a boot error
    // (see the fail-closed gate above), and retrying with the stale null would
    // error forever.
    detached(() => loadProfileForBoot(() => token === bootToken).then(() => {
      if (token !== bootToken) return
      return bootWithContext(u)
    }), 'retrying the boot')
  }
  setBootRetry(retryBoot)
  // The error screen is what a cold mobile open used to die on. Coming back to
  // the tab, or the radio finally reporting online, gets one quiet retry — the
  // user already asked to open the app.
  const bootRef = useAppBoot().bootState
  watch(bootRef, (state) => {
    if (state !== 'error') autoRetried = false
  })
  const autoRetryBoot = () => {
    if (bootState() !== 'error' || autoRetried) return
    autoRetried = true
    retryBoot()
  }
  window.addEventListener('online', autoRetryBoot)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') autoRetryBoot()
  })

  // If the auth modal closes during an add-account flow without a new sign-in,
  // drop the pending flag so we don't treat the next boot as an add.
  watch(open, (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) accounts.cancelAddIfAborted()
  })

  // Keep the switcher @username in sync after the claim-username gate. Refreshing the
  // switcher card is cosmetic, so a failure here must stay contained: nothing awaits
  // this, and an escaping rejection would surface as an unhandled one far from here.
  watch(() => profile?.value?.username, (username, prev) => {
    if (username && username !== prev && user.value) {
      accounts.refreshActiveProfile(user.value, profile.value).catch((e) => {
        console.warn('[nexow] could not refresh the active account card', e)
      })
    }
  })

  watch(
    user,
    (u, prev) => {
      const uid = userId(u)
      const prevUid = userId(prev ?? null)
      // Fresh sign-in, restored session, OR a session swap (e.g. "add account"
      // while already signed in — Supabase goes straight from user A to B, never
      // through null, so `u && !prev` alone would miss it).
      const signedIn = !!u && (!prevUid || uid !== prevUid)

      if (signedIn) {
        if (exchangeTimer) {
          clearTimeout(exchangeTimer)
          exchangeTimer = null
        }
        pendingExchange = false
        // Consume the recovery marker: it gates THIS sign-in only.
        const isReset = wantsReset
        wantsReset = false
        // The MFA probe reads only auth state — run it alongside the profile
        // fetch instead of after it (one fewer serial round-trip under the
        // splash). It never rejects (failures read as "no code owed").
        const owesCodePromise = owesSecondFactor()
        const signedInToken = bootToken
        touchBootActivity()
        detached(() => loadProfileForBoot(() => signedInToken === bootToken).then(async () => {
          if (signedInToken !== bootToken) return
          // Bookkeeping. A wedged write here must not hold the workspace behind
          // the splash — the boot is the thing the user is waiting on.
          const reloading = await withDeadline(accounts.onSignedIn(u, profile.value), 8_000).catch(() => false)
          accounts.clearSwitchNotice()
          toast.remove(ACCOUNT_SWITCH_TOAST_ID)

          // The second factor comes first, and applies to every sign-in path —
          // including OAuth, which returns through a redirect and never touches the
          // modal's own sign-in handler. A session that owes a code is not finished
          // signing in, so this gate outranks the pick-a-handle one.
          // A hung probe reads as "no code owed" — the same as a failed one. The
          // server still refuses an aal1 session that actually owes a code.
          const owesCode = await withDeadline(owesCodePromise, 12_000).catch(() => false)
          if (owesCode) {
            openAuth('mfa')
          } else if (!isReset && profile.value && !profile.value.username) {
            openAuth('claim-username')
          }

          const startBoot = async (): Promise<void> => {
            if (signedInToken !== bootToken) return
            if (reloading || isAccountSwitchInProgress()) return
            // An in-progress account switch runs its own hydration as part of the
            // swap; double-hydrating here would race it. The RESET path boots too:
            // the set-password modal overlays the hydrating/ready app — without a
            // boot the splash never settles and the modal has no mounted host.
            const alreadyLive = !!uid && bootedUid === uid && bootState() === 'ready'
            await bootWithContext(u)
            // Claims flickers re-enter this branch; don't re-queue the AI-provider
            // prompt for an account that is already up.
            if (!alreadyLive && !isWidgetAppRoute(window.location.pathname)) aiProvider.queueOnSignIn()
          }

          if (!owesCode) {
            await startBoot()
            return
          }

          // Hydration WAITS for the code. Since 0093 an aal1 session on an account
          // with a verified factor reads nothing at all — RLS refuses it — so
          // booting now would fill the workspace behind the prompt with an empty
          // account and hand the replication layer "empty" as this device's truth.
          // The gate opens either way out of the prompt: the right six digits, or a
          // recovery code that removes the factor.
          const stop = onSecondFactorCleared(() => {
            stop()
            detached(() => nuxtApp.runWithContext(() => startBoot()), 'booting after the second factor cleared')
          })
        }), 'completing sign-in')
        if (isReset) {
          openAuth('set-password')
          cleanUrl()
        }
      } else if (!u && prev) {
        if (accounts.isAdding()) accounts.cancelAddIfAborted()
        // Claims can clear briefly during token refresh / getClaims races while the
        // session cookie is still valid. Confirm before tearing the workspace down —
        // a false wall→hydrate bounce restarts the splash and looks like a double load.
        if (session.value) {
          recoverClaimsFromSession()
          return
        }
        detached(() => client.auth.getSession().then(({ data }) => {
          if (user.value) return
          if (data.session) {
            session.value = data.session
            recoverClaimsFromSession()
            return
          }
          // Involuntary session loss (expiry/revocation) — NOT the user's logout flow
          // (which wipes and reloads itself). Stop replicating and show the wall;
          // local data is left alone so a flaky refresh can't destroy anything.
          stopDocFeed()
          bootedUid = null
          setBootState('wall')
        }), 'confirming a lost session')
      } else if (!u && !pendingExchange) {
        // First boot with no claims yet: stay pending while a session may still be
        // attaching claims. Only wall once we're sure there is no session.
        if (session.value) {
          recoverClaimsFromSession()
          return
        }
        wallIfSignedOut()
      }
    },
    { immediate: true }
  )

  // Belt-and-suspenders for the implicit/hash flow, which does emit
  // PASSWORD_RECOVERY. Do NOT await a supabase call synchronously in this
  // callback — it holds an internal navigator lock and will deadlock; defer.
  const { data: sub } = client.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      queueMicrotask(() => openAuth('set-password'))
    } else if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
      // The session just rotated its single-use refresh token (TOKEN_REFRESHED), or a new
      // one was established (SIGNED_IN — which setSession also emits during a switch).
      // Re-seal it from the session THE EVENT CARRIED so the switcher never restores a
      // consumed token: replaying one trips Supabase's reuse detection, which revokes the
      // session family and forces a full re-login.
      //
      // Deliberately NOT keyed off useSupabaseUser() — on boot Supabase refreshes the
      // restored session before that ref populates, so a re-seal reading the ref would bail
      // and leave a stale token sealed. Defer — see the navigator-lock caveat above.
      queueMicrotask(() => {
        detached(() => accounts.persistSession(session), 'sealing the rotated session')
      })
    }
  })
  if (import.meta.hot) {
    import.meta.hot.dispose(() => sub.subscription.unsubscribe())
  }
})

/** Strip the auth markers (?mode=reset, leftover ?code, provider ?error=…)
 *  without a navigation. */
function cleanUrl() {
  if (!import.meta.client) return
  const url = new URL(window.location.href)
  url.searchParams.delete('mode')
  url.searchParams.delete('code')
  url.searchParams.delete('error')
  url.searchParams.delete('error_code')
  url.searchParams.delete('error_description')
  window.history.replaceState({}, '', url.pathname + url.search + url.hash)
}

function userId(u: { sub?: string; id?: string } | null | undefined): string | null {
  return u?.sub ?? u?.id ?? null
}

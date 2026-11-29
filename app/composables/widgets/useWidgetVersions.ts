// useWidgetVersions — owns a widget's prompt/code version state and the actions
// that mutate it (generate / restore / save / update). Extracted verbatim from
// WidgetPromptPanel.vue so the panel can stay focused on layout.
//
// The composable deliberately does NOT emit: actions return small result flags
// (e.g. `{ savedVersion }`) and the host component maps those onto its own
// `generated` / `clearLogs` emits. The host still owns the editor draft
// (`codeDraft`) and passes it into the actions that need it, so the modified
// check and saves operate on the live editor contents.

import type { GeneratedName } from '~/composables/codegen/useAnthropicStream'
import type { ComputedRef, Ref } from 'vue'
import { computed, ref } from 'vue'
import { totalTokens, type TokenUsage } from '~/codegen/usage'
import { recordUsage } from '~/composables/account/useUsage'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { WIDGET_STARTER_TEMPLATE } from '~/codegen/widgetPrompt'
import { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'
import { useConnections } from '~/composables/connections/useConnections'
import {
  addVersion,
  getActiveVersion,
  getWidgetRecord,
  setActiveVersion,
  type AddVersionProvenance,
  type WidgetRecord,
  type WidgetVersion
} from '~/widgets/db'
import { broadcastStoreChange } from '~/utils/persistence/crossTab'
import { planFileOps, fileOpsLabel, type FileOpsChange } from '~/widgets/fileOps'
import { ENTRY_PATH, isSingleFile, validateFiles, versionFiles, type WidgetFile } from '~/widgets/files'
import { planUpload, type UploadPlan, type UploadedFile } from '~/widgets/upload'
import { withHeadAssets, type AssetChange } from '~/widgets/assets'
import { commitAssetChange, type AssetCommitResult } from '~/widgets/assetCommit'
import { docsCommitLabel, planDocsSave, type DocsChange, type DocsSavePlan } from '~/widgets/docsEdit'
import { markAiBuild } from '~/widgets/autoRepair'
import { isCompiledWidget } from '~/widgets/compiled'
import { isAppVersion } from '~/widgets/apps/tree'
import { specCollections } from '~/widgets/apiSpec'
import { markWidgetApp, useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { useWidgetDeployAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { flushOutbox } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { widgetCollabId } from '~/sync/collabRouting'

export interface UseWidgetVersions {
  /** Raw record (versions + activeVersionId) for the current widget, or null. */
  record: Ref<WidgetRecord | null>
  /** The record has been read at least once — `record` null then means "none yet", not "loading". */
  loaded: Ref<boolean>
  /** The currently active version, or null if none generated yet. */
  activeVersion: ComputedRef<WidgetVersion | null>
  /**
   * The version the EDITOR is showing — the rail's pick when there is one, otherwise
   * whatever is running (see useWidgetVersionPick).
   *
   * Every editor surface reads this rather than `activeVersion`, which is what makes
   * the Chat rail, the Wires tab and the Code tab agree: they share one pick, held in
   * app-wide state, instead of each resolving "the current version" from its own copy
   * of the record.
   */
  selectedVersion: ComputedRef<WidgetVersion | null>
  /** The newest local version — what "latest" means when the run prompt offers it. */
  latestVersion: ComputedRef<WidgetVersion | null>
  /** True when the editor is showing the newest version (or has nothing to show). */
  isLatestSelected: ComputedRef<boolean>
  /** Inspect a version WITHOUT loading it: the running widget is untouched. Pass null
   *  to follow the active version again. */
  select(versionId: string | null): void
  /** True before the widget has any generated version (its first prompt). */
  isFirstPrompt: ComputedRef<boolean>
  /** True when this copy came from a version published COMPILED: it may be run, but not
   *  edited, re-chatted or re-versioned. Every mutator below refuses while it is set. */
  readOnly: ComputedRef<boolean>
  /** Versions newest-first, for history display. */
  history: ComputedRef<WidgetVersion[]>
  /** True while a generation request is streaming. */
  generating: Ref<boolean>
  /** The generated code as it streams in (for a live preview). */
  streamedCode: Ref<string>
  /** The last generation error message, or null. */
  error: Ref<string | null>
  /** Whether the given editor draft differs from the SELECTED version's code. */
  isModified(codeDraft: string): boolean
  /** Reload the record from IndexedDB; returns the selected version's code. */
  refresh(): Promise<string>
  /** Generate a new version from a prompt; resolves to a result flag or null on failure. */
  generate(promptText: string): Promise<{ savedVersion: boolean } | null>
  /** Persist code produced OUT OF BAND (the chat's write_widget tool) as a new
   *  version, then commit (bumps revision → the running widget reloads + snapshots).
   *  The AI turn already streamed/accounted itself; this only writes the result. */
  commitGeneratedCode(args: { prompt: string; code: string; files?: WidgetFile[] | null; usage?: TokenUsage | null; auto?: boolean; model?: string; deployBackend?: boolean }): Promise<{ savedVersion: boolean } | null>
  /** Derive a short title from a prompt (empty string on failure). */
  generateTitle(promptText: string): Promise<string>
  /** The title plus an icon choice for it, from the same call (icon null when none fits). */
  generateName(promptText: string): Promise<GeneratedName>
  /** Roll back to a previous version (sets it active). Resolves false when that version no
   *  longer exists — history is pruned locally, so a chat chip can outlive its version. */
  restore(versionId: string): Promise<boolean>
  /** Append the draft as a new version (if changed). Returns whether it saved.
   *  `prompt` labels the version for callers that know what the edit was. */
  saveCode(codeDraft: string, opts?: { prompt?: string; edits?: Record<string, string> }): Promise<{ savedVersion: boolean; error?: string } | null>
  /** Save an edit of the active version. APPENDS a superseding version (origin 'amend')
   *  rather than rewriting the committed one in place — an immutable history cannot have
   *  one version id standing for two different code bodies. */
  updateCurrent(codeDraft: string, edits?: Record<string, string>): Promise<{ savedVersion: boolean; error?: string } | null>
  /** Add files the user picked off disk to the SELECTED version's tree and commit the
   *  result as a new version. The returned plan says what landed and why, so the caller
   *  can report it; `savedVersion` is false for every refusal (`plan.error` explains). */
  addFiles(uploads: UploadedFile[]): Promise<UploadPlan & { savedVersion: boolean }>
  /** Add, replace or remove uploaded FILES (images, video, PDF, Word, Excel — pointers
   *  under assets/, see ~/widgets/assets) on the SELECTED version, like addFiles. */
  commitAssets(change: AssetChange): Promise<AssetCommitResult>
  /** Create / rename / delete text files (plus any pending edits) as ONE commit on the
   *  SELECTED version. `codeDraft` is the entry's live text. */
  editFiles(codeDraft: string, change: FileOpsChange): Promise<{ savedVersion: boolean; error?: string; landed?: Record<string, string> }>
  /** Commit a hand edit of the docs — pages and the pictures/videos they embed — as ONE
   *  version on the SELECTED version (~/widgets/docsEdit). */
  saveDocs(change: DocsChange): Promise<DocsSavePlan & { savedVersion: boolean }>
  /** Cancel the in-flight generation (Stop button). */
  cancel(): void
}

/** Tries one deploy-on-commit gets, and the wait between them: a little over a deploy's lease. */
const DEPLOY_ATTEMPTS = 4
const DEPLOY_RETRY_MS = 4_000

export function useWidgetVersions(widgetId: () => string): UseWidgetVersions {
  // One AI instance owns the whole generation lifecycle; the panel reads its
  // streaming state (generating / streamedCode / error) through this composable
  // so the live preview reflects the request this composable actually drives.
  // That state is shared per widget id (useWidgetGeneration), so a generation
  // started here keeps streaming into whatever panel instance is mounted next.
  const { generate: generateCode, generateTitle, generateNameAndIcon, generating, streamedCode, error, abort } = useWidgetAI(widgetId())
  const { revision } = useWidgetGeneration(widgetId())
  const { providerInfo, connectedVenueBriefs, connectedVenueDocs } = useConnections()
  // For stamping usage events with what actually ran (model + who paid).
  const { mode, model } = useApiKey()

  // The record is local to this composable instance — re-read from IndexedDB on
  // mount. It need not be shared: a finished generation bumps `revision`, and
  // WidgetView reacts by reloading the running code AND switching to the UI view,
  // which unmounts the prompt panel, so no panel instance has to reactively show
  // the post-generation history. Sharing it would only duplicate the code in memory.
  const record = ref<WidgetRecord | null>(null)
  const loaded = ref(false)
  // Captured here (setup context) because refresh() runs from async continuations.
  const appState = useWidgetAppState()
  const deployAttempts = useWidgetDeployAttempts()

  const activeVersion = computed<WidgetVersion | null>(() => {
    const r = record.value
    if (!r || !r.activeVersionId) return null
    return r.versions.find((v) => v.id === r.activeVersionId) ?? null
  })

  // WHAT THE EDITOR IS LOOKING AT, as opposed to what the widget is running. Shared
  // app-wide (useWidgetVersionPick) so this composable's two live instances — the
  // chat's and the panel's — resolve it identically even though each holds its own
  // copy of the record.
  const picks = useWidgetVersionPick()

  /** The newest local version. `versions` is append-only, so that is simply the last. */
  const latestVersion = computed<WidgetVersion | null>(
    () => record.value?.versions.at(-1) ?? null
  )

  const selectedVersion = computed<WidgetVersion | null>(() => {
    const picked = picks.pickedId(widgetId())
    if (!picked) return activeVersion.value
    // A pick can outlive the version it names (history is pruned locally, and another
    // device can prune ours). Falling back to the running version is the only honest
    // answer left; the rail then marks the running one, which is what is on screen.
    return record.value?.versions.find((v) => v.id === picked) ?? activeVersion.value
  })

  const isLatestSelected = computed(() => {
    const latest = latestVersion.value
    return !latest || selectedVersion.value?.id === latest.id
  })

  function select(versionId: string | null): void {
    picks.pick(widgetId(), versionId)
  }

  // No versions yet → this is the widget's very first prompt.
  const isFirstPrompt = computed(() => !record.value?.versions.length)

  /**
   * This copy was installed from a version published COMPILED, so it may not be edited,
   * re-chatted or re-versioned (see ~/widgets/compiled).
   *
   * Enforced HERE, at the store seam every mutation funnels through, rather than only by
   * hiding buttons: `saveCode`, `updateCurrent` and `commitGeneratedCode` are reachable
   * from several surfaces and from the chat agent, and a constraint that lives in a
   * template is one refactor away from not existing.
   */
  const readOnly = computed(() => isCompiledWidget(record.value))

  /**
   * Who is committing, for a version's immutable attribution stamp.
   *
   * The username is denormalized ON PURPOSE: usernames are user-settable, so resolving the
   * author by joining live would silently rewrite the recorded history of who wrote what
   * every time someone renamed themselves. This records the name as it was at commit time.
   * Absent in privacy mode / when signed out, which is honest — there is no account to
   * attribute to.
   */
  function authorStamp(): { authorId?: string, authorUsername?: string } {
    try {
      const { userId, profile } = useAuth()
      const authorId = userId.value ?? undefined
      const authorUsername = profile.value?.username ?? undefined
      return { ...(authorId ? { authorId } : {}), ...(authorUsername ? { authorUsername } : {}) }
    } catch {
      // Outside a Nuxt context (or signed out) there is simply nobody to attribute to.
      return {}
    }
  }

  /** The stamp for an AI-produced version: who, plus what actually ran. `ran` overrides
   *  the picked model when the turn ran on another (Turbo's billing id). */
  function aiStamp(ran?: string): AddVersionProvenance {
    return { origin: 'ai', model: ran ?? model.value, mode: mode.value, ...authorStamp() }
  }

  // Newest first for display.
  const history = computed(() => (record.value ? [...record.value.versions].reverse() : []))

  // The editor has unsaved changes vs. the SELECTED version's stored code — the one
  // the Code tab is actually showing. Comparing against the ACTIVE version instead
  // would mark the whole of v4 as "modified" the moment you opened it from the rail,
  // and then offer to save the code you had only been reading.
  function isModified(codeDraft: string, edits?: Record<string, string>): boolean {
    if (edits && Object.keys(edits).length) return true
    const stored = selectedVersion.value?.code ?? ''
    if (codeDraft === stored) return false
    // Pristine starter skeleton before the first version exists — nothing to save yet.
    if (!selectedVersion.value && codeDraft === WIDGET_STARTER_TEMPLATE) return false
    return true
  }

  async function refresh(): Promise<string> {
    record.value = (await getWidgetRecord(widgetId())) ?? null
    loaded.value = true
    // Header chrome (editor-tab icons, the app badge) asks the shared map, not the record.
    markWidgetApp(appState, widgetId(), isAppVersion(activeVersion.value), specCollections(record.value?.api).length > 0)
    return selectedVersion.value?.code ?? ''
  }

  // Re-read the record after a mutation, then signal completion. WidgetView (and
  // any other panel instance) watches `revision` to reload the running code once
  // the new version is actually persisted — note this fires AFTER addVersion, not
  // when streaming ends, so observers never read a half-written record.
  async function commit(opts: { fromBuilder?: boolean } = {}): Promise<void> {
    // A new version lands: the editor follows it. Leaving the pick in place would
    // leave the builder reading v4 while the widget it just built runs v9.
    picks.clear(widgetId())
    await refresh()
    revision.value++
    // Tell other tabs this widget's code changed so their mounted runtime reloads
    // it from IndexedDB (reload / last-writer-wins, not a merge).
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(Boolean(opts.fromBuilder))
    // The widget's public repo, when it has one (or this commit just forked a registered
    // widget): pushed shortly after, off the critical path. Lazy, so the registry code
    // stays out of every bundle that commits.
    const id = widgetId()
    if (isCloudMode() && !widgetCollabId(id)) {
      void import('~/widgets/repo/sync').then((m) => m.notifyRepoCommitted(id)).catch(() => {})
    }
  }

  // DEPLOY ON COMMIT. A backend the builder wrote goes live with its commit, first deploy
  // included: the user asked for it by asking for what needs it. Anything that would act on
  // its own with their money or their accounts waits for one click (holdRisky, on the
  // server). An edit from anywhere else only redeploys what is already deployed, so the
  // backend never runs code the editor no longer shows, and never starts by surprise.
  //
  // Fire and forget: the deployments row flips to `deploying` and the chat's result card and
  // the Backend tab carry the outcome; a failure there is not the commit's to block on.
  function deployCommitted(fromBuilder: boolean): void {
    const head = record.value
    const active = activeVersion.value
    if (!head || !active || !isAppVersion(active)) return
    const state = head.app?.status?.state
    const deployed = state === 'live' || state === 'error' || state === 'deploying'
    // A guest's build on someone else's screen, or a local-only widget, deploys nothing by
    // itself: the server cannot read a tree it was never given, and a guest does not get to
    // start jobs on the owner's account.
    const auto = fromBuilder && isCloudMode() && !widgetCollabId(widgetId())
    if (!deployed && !auto) return
    void deployVersion(active.id, auto)
  }

  /** The server reads the tree from the cloud, so the commit has to get there first, or the
   *  version is not found. A deploy already in flight gets a retry too: without it, a commit
   *  landing during one would simply never be deployed. */
  async function deployVersion(versionId: string, auto: boolean): Promise<void> {
    const id = widgetId()
    if (auto) deployAttempts.begin(id)
    await flushOutbox().catch(() => false)
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await $fetch<{ ok?: boolean; message?: string; issues?: string[] }>('/api/widgets/apps/deploy', {
          method: 'POST',
          // Every deploy-on-commit is one nobody pressed a button for, so all of them hold.
          body: { widgetId: id, versionId, auto: true }
        })
        if (auto) deployAttempts.settle(id, res?.ok === false ? { message: res.message ?? 'Deploy failed', issues: res.issues } : null)
        return
      } catch (err) {
        const status = (err as { statusCode?: number })?.statusCode
        if ((status === 409 || status === 404) && attempt < DEPLOY_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, DEPLOY_RETRY_MS))
          continue
        }
        console.warn('[nexow] widget app deploy on commit failed', err)
        const message = (err as { statusMessage?: string; message?: string })?.statusMessage ?? (err as Error)?.message ?? 'Deploy failed'
        if (auto) deployAttempts.settle(id, { message })
        return
      }
    }
  }

  async function generate(promptText: string): Promise<{ savedVersion: boolean } | null> {
    const text = promptText.trim()
    if (!text) return null
    // Re-entrancy guard: a second generation would interleave into the shared
    // streamedCode/generating state and append a duplicate forked version.
    if (generating.value) return null
    if (readOnly.value) return null
    try {
      // Attach up-to-date API docs for connected venues so the model targets the
      // right endpoints/symbol formats. Briefs are loaded + capped lazily, and
      // scoped to the venues this prompt (and the code we're iterating on)
      // plausibly targets — the capability cards already cover every venue.
      const relevantTo = `${text}\n${activeVersion.value?.code ?? ''}`
      const providers = providerInfo()
      const briefs = await connectedVenueBriefs(relevantTo)
      const briefById = new Map(briefs.map((b) => [b.id, b.brief]))
      // Deep reference docs the model may pull on demand (get_venue_doc tool),
      // scoped to the same relevant venues as the briefs.
      const docIndex = connectedVenueDocs(relevantTo)
      const { code, usage } = await generateCode({
        prompt: text,
        previousCode: activeVersion.value?.code,
        history: record.value?.versions.map((v) => ({ prompt: v.prompt })),
        providers: providers.map((p) => (briefById.has(p.id) ? { ...p, brief: briefById.get(p.id) } : p)),
        docIndex
      })
      const version = await addVersion(widgetId(), {
        prompt: text,
        code,
        parentId: record.value?.activeVersionId ?? undefined,
        usage: usage ?? undefined,
        provenance: aiStamp()
      })
      await commit()
      // Arm runtime auto-repair for this fresh AI build: if it crashes within the
      // window, the runtime host fires one automatic fix turn (autoRepair.ts).
      markAiBuild(widgetId(), version.id)
      // Account the spend (fire-and-forget) with the version it produced.
      if (usage && totalTokens(usage) > 0) {
        void recordUsage({
          kind: 'widget',
          mode: mode.value,
          model: model.value,
          label: text,
          widgetId: widgetId(),
          versionId: version.id,
          usage
        })
      }
      return { savedVersion: true }
    } catch {
      // error surfaced via useWidgetAI().error in the host
      return null
    }
  }

  // Chat-driven build: the write_widget tool already produced (and the AI turn
  // already accounted) the code. Persist it as a new version off the active one,
  // commit, and record the spend against the version it created — the same tail as
  // generate(), minus the prompt→model round-trip which the chat turn owns.
  async function commitGeneratedCode(
    args: {
      prompt: string
      code: string
      files?: WidgetFile[] | null
      usage?: TokenUsage | null
      auto?: boolean
      /** What the turn ran on, when not the picked model — the usage record prices by it. */
      model?: string
      /** The builder wrote this: a backend in it goes live with the commit (deployCommitted). */
      deployBackend?: boolean
    }
  ): Promise<{ savedVersion: boolean } | null> {
    const code = args.code.trim()
    if (!code) return null
    // A compiled copy has no build history to extend and no source its author agreed to
    // hand over; refuse before a version is minted rather than after.
    if (readOnly.value) return null
    const prompt = args.prompt.trim() || '(chat edit)'
    // HEAD WINS for file pointers (~/widgets/assets). The turn's tree is a snapshot of the
    // version it started from; a file uploaded, edited or removed while it ran lives only in
    // the CURRENT head, so read that fresh — `record` is this instance's copy and can be
    // stale by a whole build. A tree with no pointers on either side passes through as-is.
    const head = await getActiveVersion(widgetId())
    const built = args.files?.length ? args.files : [{ path: ENTRY_PATH, code }]
    const tree = withHeadAssets(built, head ? versionFiles(head) : null)
    const version = await addVersion(widgetId(), {
      prompt,
      code: tree.find((f) => f.path === ENTRY_PATH)?.code ?? code,
      // Only present when the build produced a tree; addVersion drops it back to the
      // single-file shape when there is one file, so nothing changes for most widgets.
      ...(tree.length > 1 || args.files?.length ? { files: tree } : {}),
      parentId: record.value?.activeVersionId ?? undefined,
      usage: args.usage ?? undefined,
      provenance: aiStamp(args.model)
    })
    await commit({ fromBuilder: args.deployBackend })
    // Arm runtime auto-repair. `auto` marks a version an auto-repair turn itself
    // built — ineligible for another automatic turn, so repairs can never chain.
    markAiBuild(widgetId(), version.id, { auto: args.auto })
    if (args.usage && totalTokens(args.usage) > 0) {
      void recordUsage({
        kind: 'widget',
        mode: mode.value,
        model: args.model ?? model.value,
        label: prompt,
        widgetId: widgetId(),
        versionId: version.id,
        usage: args.usage
      })
    }
    return { savedVersion: true }
  }

  /**
   * Roll back to a previous version. Resolves FALSE when that version no longer exists.
   *
   * It can genuinely be gone: a chat message keeps `versionId` forever, but the local driver
   * still prunes history, so a chip can outlive the version it points at. setActiveVersion
   * no-ops silently on a missing id — and the caller then flipped to the widget view anyway,
   * so the user clicked "v3f2a1" and was shown a DIFFERENT version's code with no indication
   * anything had failed. Reporting it lets the caller say so instead.
   */
  async function restore(versionId: string): Promise<boolean> {
    await refresh()
    if (!record.value?.versions.some((v) => v.id === versionId)) return false
    // The PICK is left alone on purpose. Restoring is "run this", not "stop reading
    // it": the run prompt calls this with the version the user was already inspecting,
    // and clearing the pick here would drop the record of what they chose — and, on the
    // next visit, ask them about it all over again.
    await setActiveVersion(widgetId(), versionId)
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return true
  }

  /**
   * The tree a hand-edited entry module commits WITH.
   *
   * The Code tab edits `index.js` alone, but a version is committed as a whole tree, so a
   * save has to carry the active version's other files across unchanged. Committing the
   * draft as a bare `code` string wrote a single-file version whose index.js still imported
   * the lib/*.js that had just been dropped — the widget broke on the first save after the
   * agent split it. Undefined for a single-file widget, so the common case is untouched.
   */
  function treeWithEntry(codeDraft: string, edits: Record<string, string> = {}): WidgetFile[] | undefined {
    // The SELECTED version's tree: the editor edits what it is showing, so a save made
    // while reading v4 carries v4's other files — not the running version's. `edits` are
    // the hand-edited non-entry files (README, docs, JSON…), by path.
    const tree = versionFiles(selectedVersion.value)
    if (isSingleFile(tree)) return undefined
    return tree.map((f) => {
      if (f.path === ENTRY_PATH) return { ...f, code: codeDraft }
      return f.path in edits ? { ...f, code: edits[f.path]! } : f
    })
  }

  async function saveCode(codeDraft: string, opts: { prompt?: string; edits?: Record<string, string> } = {}): Promise<{ savedVersion: boolean; error?: string } | null> {
    if (!codeDraft.trim() || !isModified(codeDraft, opts.edits)) return null
    if (readOnly.value) return null
    const files = treeWithEntry(codeDraft, opts.edits)
    const invalid = files ? validateFiles(files) : null
    if (invalid) return { savedVersion: false, error: invalid }
    await addVersion(widgetId(), {
      // A hand-written version is labelled as one. It used to inherit the PREVIOUS
      // version's prompt "for display continuity", which put an AI prompt above code the
      // model never wrote — and with `usage` absent it was indistinguishable from an AI
      // version that predated token accounting.
      //
      // A caller that KNOWS what the edit was (the website editor: "Embed: <url>") says
      // so instead; the generic label is the fallback for a free-form code edit.
      prompt: opts.prompt?.trim() || '(manual edit)',
      code: codeDraft,
      ...(files ? { files } : {}),
      // Parented to what was on screen. Saving an edit of v4 forks off v4, which is
      // both what the user did and what the rail then draws.
      parentId: selectedVersion.value?.id ?? undefined,
      provenance: { origin: 'manual', ...authorStamp() }
    })
    // addVersion makes the new version active — the editor follows it rather than
    // staying parked on the one it was forked from.
    picks.clear(widgetId())
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return { savedVersion: true }
  }

  /**
   * Save an edit of the active version's code.
   *
   * This used to overwrite that version's `code` IN PLACE, keeping its id, its createdAt and
   * its token count — so version `a1b2c3d` could claim it was generated at time T for N
   * tokens while containing code that never came from that generation. If it had already been
   * published, the public copy still held the OLD code under the same id: two different code
   * bodies sharing one identifier. That is incompatible with an immutable, attributable
   * history, and it was reachable from a first-class button in the Code tab.
   *
   * So it APPENDS instead — a new version marked `origin: 'amend'`, parented to the one it
   * supersedes. The user-visible outcome is the same ("my edit is saved and running"); what
   * changes is that the record it replaces still exists and still says what it always said.
   */
  async function updateCurrent(codeDraft: string, edits?: Record<string, string>): Promise<{ savedVersion: boolean; error?: string } | null> {
    const versionId = selectedVersion.value?.id
    if (!versionId || !codeDraft.trim() || !isModified(codeDraft, edits)) return null
    if (readOnly.value) return null
    const files = treeWithEntry(codeDraft, edits)
    const invalid = files ? validateFiles(files) : null
    if (invalid) return { savedVersion: false, error: invalid }
    await addVersion(widgetId(), {
      prompt: selectedVersion.value?.prompt ?? '(manual edit)',
      code: codeDraft,
      ...(files ? { files } : {}),
      parentId: versionId,
      provenance: { origin: 'amend', ...authorStamp() }
    })
    picks.clear(widgetId())
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return { savedVersion: true }
  }

  /**
   * Commit files the user uploaded.
   *
   * Goes through the same addVersion path a build does — a hand-added file is a real
   * commit with a parent, an author stamp and a place on the rail, not a mutation of the
   * version that happens to be open. Merging is pure (planUpload); this function owns
   * only the refusals that need app state (compiled-read-only) and the write.
   *
   * The merge base is the SELECTED version, matching saveCode: files dropped while
   * reading v4 join v4's tree and fork off v4, rather than silently landing on whatever
   * the widget is currently running.
   */
  async function addFiles(uploads: UploadedFile[]): Promise<UploadPlan & { savedVersion: boolean }> {
    const refuse = (error: string): UploadPlan & { savedVersion: boolean } =>
      ({ files: null, error, added: [], replaced: [], rejected: [], savedVersion: false })
    if (readOnly.value) {
      return refuse('This widget was published compiled — its files cannot be changed.')
    }
    const plan = planUpload(versionFiles(selectedVersion.value), uploads)
    if (!plan.files) return { ...plan, savedVersion: false }

    const touched = [...plan.added, ...plan.replaced]
    await addVersion(widgetId(), {
      // Labelled for what it is, like '(manual edit)' — the rail and the version list read
      // this, and inheriting the previous version's AI prompt would credit the model with
      // a file a person dropped in.
      prompt: `(uploaded ${touched.length === 1 ? touched[0] : `${touched.length} files`})`,
      code: plan.files.find((f) => f.path === ENTRY_PATH)?.code ?? '',
      files: plan.files,
      parentId: selectedVersion.value?.id ?? undefined,
      provenance: { origin: 'manual', ...authorStamp() }
    })
    picks.clear(widgetId())
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return { ...plan, savedVersion: true }
  }

  /**
   * Commit docs a person edited in the Docs tab: pages written, removed or renamed, plus the
   * pictures and videos added in the same edit — ONE version (~/widgets/docsEdit), parented to
   * the version being read, like saveCode / addFiles. Refused on a compiled copy.
   */
  async function saveDocs(change: DocsChange): Promise<DocsSavePlan & { savedVersion: boolean }> {
    if (readOnly.value) {
      return { files: null, error: 'This widget was published compiled — its files cannot be changed.', changed: [], savedVersion: false }
    }
    const plan = planDocsSave(versionFiles(selectedVersion.value), change)
    if (!plan.files) return { ...plan, savedVersion: false }
    await addVersion(widgetId(), {
      prompt: docsCommitLabel(plan.changed),
      code: plan.files.find((f) => f.path === ENTRY_PATH)?.code ?? '',
      files: plan.files,
      parentId: selectedVersion.value?.id ?? undefined,
      provenance: { origin: 'manual', ...authorStamp() }
    })
    picks.clear(widgetId())
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return { ...plan, savedVersion: true }
  }

  async function editFiles(codeDraft: string, change: FileOpsChange): Promise<{ savedVersion: boolean; error?: string; landed?: Record<string, string> }> {
    if (readOnly.value) return { savedVersion: false, error: 'This widget was published compiled — its files cannot be changed.' }
    // The entry's draft rides along, so a rename never reverts what is on screen.
    const base = versionFiles(selectedVersion.value).map((f) => (f.path === ENTRY_PATH ? { ...f, code: codeDraft } : f))
    const plan = planFileOps(base, change)
    if (!plan.files) return { savedVersion: false, error: plan.error ?? undefined }
    await addVersion(widgetId(), {
      prompt: fileOpsLabel(change, plan.landed),
      code: plan.files.find((f) => f.path === ENTRY_PATH)?.code ?? '',
      files: plan.files,
      parentId: selectedVersion.value?.id ?? undefined,
      provenance: { origin: 'manual', ...authorStamp() }
    })
    picks.clear(widgetId())
    await refresh()
    broadcastStoreChange('widgets', widgetId())
    deployCommitted(false)
    return { savedVersion: true, landed: plan.landed }
  }

  /**
   * The builder's door into ~/widgets/assetCommit: same commit as a running widget's, but
   * based on the SELECTED version (the one the Code tab is showing), like addFiles and
   * saveCode — a file dropped while reading v4 joins v4's tree.
   */
  async function commitAssets(change: AssetChange): Promise<AssetCommitResult> {
    if (readOnly.value) {
      return { files: null, error: 'This widget was published compiled — its files cannot be changed.', added: [], replaced: [], removed: [], versionId: null }
    }
    const result = await commitAssetChange(widgetId(), change, {
      base: selectedVersion.value ?? null,
      author: authorStamp()
    })
    if (result.versionId) {
      picks.clear(widgetId())
      await refresh()
      deployCommitted(false)
    }
    return result
  }

  return {
    record,
    loaded,
    activeVersion,
    selectedVersion,
    latestVersion,
    isLatestSelected,
    select,
    isFirstPrompt,
    readOnly,
    history,
    generating,
    streamedCode,
    error,
    isModified,
    refresh,
    generate,
    commitGeneratedCode,
    generateTitle,
    generateName: generateNameAndIcon,
    restore,
    saveCode,
    updateCurrent,
    addFiles,
    commitAssets,
    editFiles,
    saveDocs,
    cancel: abort
  }
}

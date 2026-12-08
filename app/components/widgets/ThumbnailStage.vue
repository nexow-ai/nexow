<script setup lang="ts">
// A one-shot, invisible widget runtime used only to rasterize a thumbnail at
// share/publish time — mounted, captured via the existing useWidgetThumbnails
// pipeline, and torn down immediately after. Never on-screen, never left running:
// callers (the community composer, the marketplace share dialog) have no live
// widget instance to ask, so this stages one just long enough to ask it once.
//
// The same mount answers a second question the app used to never ask: does this
// widget actually WORK? Its logs are collected while it runs, and smokeVerdict
// reads them for the failures that reach other people — a module that throws on
// boot, an animation loop that re-arms twice a frame (the sandbox's rAF guard
// reports itself here), a widget that renders nothing at all. One mount, both
// answers; see ~/widgets/smokeTest.
import { RENDER_SCENARIOS, renderIssues } from '~/widgets/renderValidation'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { smokeVerdict, type SmokeVerdict } from '~/widgets/smokeTest'
import type { WidgetLogEntry } from '~/widgets/db'
import { entryCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { DRAFT_CHECK_SIZE, draftFindings } from '~/widgets/draftCheck'

/** After the draft says it painted: let a first data answer land before judging the pixels. */
const DRAFT_SETTLE_MS = 1_500
/** How long the draft may take to boot (it can wait for a mount slot behind the live widget
 *  the build is updating). Past this the run says nothing about its pixels: a slow boot is
 *  not a blank widget. Stays well under DRAFT_CHECK_TIMEOUT_MS. */
const DRAFT_BOOT_MS = 6_000
/** A blank reading is taken twice, this far apart, before it becomes a finding. */
const DRAFT_RECHECK_MS = 1_000

/** What to mount: a version's file tree, or a bare module for the callers that only
 *  ever had one (a single-file widget is exactly a one-entry tree). */
export type StageSource = string | readonly WidgetFile[]

const thumbnails = useWidgetThumbnails()
// The whole tree is staged, never the entry alone: a multi-file widget mounted from
// its index.js fails on its first relative import, so its thumbnail came back null and
// the pre-publish smoke test reported a boot error for a widget that works.
const pending = ref<{ id: string; code: string; files: WidgetFile[]; draft?: boolean } | null>(null)
let logs: WidgetLogEntry[] = []
/** The staged runtime took its cover down: the sandbox painted (see Runtime's 'revealed'). */
let revealed = false
let onRevealed: (() => void) | null = null
function markRevealed() {
  revealed = true
  onRevealed?.()
}
const runtime = ref<{ probe: () => Promise<import('~/widgets/stats/types').WidgetPerfProbe>; auditTheme: (dark: boolean) => void; auditPause: () => void; auditResume: () => void } | null>(null)
const scenario = ref<{ width: number; height: number; zoom: number }>(RENDER_SCENARIOS[0])

function filesOf(source: StageSource): WidgetFile[] {
  return typeof source === 'string' ? versionFiles({ code: source }) : [...source]
}

function onLog(entry: WidgetLogEntry) {
  // Bounded: a widget logging in a loop must not grow this without limit while
  // the stage is up.
  if (logs.length < 200) logs.push(entry)
}

/** Mount `code` off-screen, wait for it to render, capture + downscale, tear down.
 *  Returns the data URL, or null if the widget never became capturable / the
 *  capture failed — a missing thumbnail is non-fatal for callers (placeholder card). */
async function captureCode(source: StageSource): Promise<string | null> {
  return (await stage(source)).thumbnail
}

/**
 * One mount at a time. The stage holds a single widget, and a publish dialog can ask twice
 * (a picture when it opens or on Retake, then the smoke test on publish); a second run
 * replacing the first mid-capture would answer for the wrong widget, or for none.
 */
let queue: Promise<unknown> = Promise.resolve()

/** Same single mount, both answers: the thumbnail and what the run revealed. */
function stage(source: StageSource): Promise<{ thumbnail: string | null; verdict: SmokeVerdict }> {
  const run = queue.then(() => stageNow(source), () => stageNow(source))
  queue = run.catch(() => {})
  return run
}

async function stageNow(source: StageSource): Promise<{ thumbnail: string | null; verdict: SmokeVerdict }> {
  scenario.value = RENDER_SCENARIOS[0]
  const id = `thumb-stage:${crypto.randomUUID()}`
  logs = []
  const files = filesOf(source)
  pending.value = { id, code: entryCode({ files }), files }
  await nextTick()
  try {
    const thumbnail = await thumbnails.captureThumbnailFor(id, { settleMs: 900, maxWaitMs: 5000 })
    const verdict = smokeVerdict(logs, !!thumbnail)
    // Three bounded probes, on the SAME sandbox: resizing never repeats render()
    // or replays an initial action. The bridge bounds each round trip to 3s.
    for (const entry of RENDER_SCENARIOS) {
      if (!runtime.value) break
      scenario.value = entry
      runtime.value.auditTheme(entry.dark)
      await nextTick()
      await new Promise(resolve => setTimeout(resolve, 200))
      try {
        verdict.issues.push(...renderIssues(await runtime.value.probe(), entry.name))
      } catch {
        verdict.issues.push({ code: 'runtime-error', detail: `${entry.name}: sandbox did not respond` })
        break
      }
    }
    if (runtime.value) {
      runtime.value.auditPause()
      runtime.value.auditResume()
      try { verdict.issues.push(...renderIssues(await runtime.value.probe(), 'resume')) } catch {
        verdict.issues.push({ code: 'runtime-error', detail: 'resume: sandbox did not respond' })
      }
    }
    for (const issue of smokeVerdict(logs, !!thumbnail).issues) {
      if (!verdict.issues.some(existing => existing.code === issue.code && existing.detail === issue.detail)) verdict.issues.push(issue)
    }
    verdict.ok = verdict.issues.length === 0
    return { thumbnail, verdict }
  } finally {
    pending.value = null
    void thumbnails.removeThumbnail(id)
  }
}

/** Run a build's draft once, unable to act on anything (see ~/widgets/draftCheck), in the
 *  user's own theme, and report what is provably wrong with it. */
function checkDraft(files: readonly WidgetFile[]): Promise<string[]> {
  const run = queue.then(() => checkDraftNow(files), () => checkDraftNow(files))
  queue = run.catch(() => {})
  return run
}

async function checkDraftNow(files: readonly WidgetFile[]): Promise<string[]> {
  scenario.value = { ...DRAFT_CHECK_SIZE, zoom: 1 }
  logs = []
  revealed = false
  pending.value = { id: `thumb-stage:${crypto.randomUUID()}`, code: entryCode({ files: [...files] }), files: [...files], draft: true }
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  try {
    await nextTick()
    // Judged from when it PAINTED, not from when it was asked to mount: a fixed wait read a
    // draft still booting (queued behind the live widget) as "showed nothing at all", and
    // the model then rewrote a working widget to answer it.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, DRAFT_BOOT_MS)
      onRevealed = () => { clearTimeout(timer); resolve() }
      if (revealed) onRevealed()
    })
    onRevealed = null
    if (!revealed) return draftFindings(logs, null)
    await sleep(DRAFT_SETTLE_MS)
    const read = () => (runtime.value ? runtime.value.probe().catch(() => null) : Promise.resolve(null))
    let probe = await read()
    if (probe && probe.rendered === false) {
      await sleep(DRAFT_RECHECK_MS)
      probe = await read()
    }
    return draftFindings(logs, probe)
  } finally {
    onRevealed = null
    pending.value = null
  }
}

/** Verdict only, for callers that already have a thumbnail. */
async function smokeTest(source: StageSource): Promise<SmokeVerdict> {
  return (await stage(source)).verdict
}

defineExpose({ captureCode, stage, smokeTest, checkDraft })
</script>

<template>
  <!-- Inside the viewport, under everything and invisible — NOT translated off-screen.
       Chrome stops rendering a cross-origin iframe that is entirely outside the
       viewport, so the sandbox never answered the capture request: every staged
       capture ran into its 20 s timeout twice and came back empty (and the smoke
       test read that as "renders nothing"). -->
  <div
    v-if="pending"
    aria-hidden="true"
    class="pointer-events-none fixed left-0 top-0 -z-10 opacity-0"
    :style="{ width: `${scenario.width}px`, height: `${scenario.height}px` }"
  >
    <WidgetsRuntime ref="runtime" :zoom="scenario.zoom" :code="pending.code" :files="pending.files" :widget-id="pending.id" :spectator="pending.draft" :embeds-inert="pending.draft" stats="off" @log="onLog" @revealed="markRevealed" />
  </div>
</template>

<script setup lang="ts">
// Empty-widget hero: a small grid of starter actions for a brand-new widget —
// generate one from a prompt, drop in a photo/camera/link straight away, or
// browse the marketplace instead of generating. Decorative motion honours
// prefers-reduced-motion. Each tile is self-contained: it either asks the host
// (View.vue) to switch this widget into the prompt composer, or writes a starter
// code module straight onto THIS widget via the shared dashboards store — no new
// widget is created, the one already on the canvas gets its first version.
import { computed, nextTick, onMounted, ref } from 'vue'
import { cameraWidgetCode } from '~/utils/dashboard/cameraWidget'
import { pcWidgetCode } from '~/utils/dashboard/pcWidget'
import type { VmOs } from '~/widgets/vm/types'
import { embedWidgetCode, embedWidgetTitle, openEmbedFormFor, parseEmbedUrl } from '~/utils/dashboard/embedWidget'
import { ANDROID_WIDGET_TITLE, phoneWidgetCode, phoneWidgetTitle } from '~/utils/dashboard/phoneWidget'
import { usePhones } from '~/composables/phones/usePhones'
import { ASSET_ACCEPT, assetKindOf } from '~/widgets/assets'
import { AssetStoreError, putAsset } from '~/widgets/assetStore'
import { blankSheetFile } from '~/files/blankSheet'
import { blankDocFile } from '~/files/blankDoc'
import { assetErrorMessage, fileWidgetTree } from '~/files/fileWidgetTree'
import { pickRandom, randomBetween, SCENE_COLORS } from '~/utils/dashboard/chartScenes'
import { notify } from '~/utils/notify'
import { textTileBackground } from '~/utils/community/postVisual'
import { isDraftEntry, type LibraryEntry } from '~/widgets/db'
import { postEmbedJson } from '~/widgets/webEmbedRoutes'
import { finderEntries } from '~/widgets/widgetFinder'
import { COLLAB_WORKSPACE_ID } from '~/widgets/dashboards/types'
import { siteHost } from '~/utils/dashboard/embedTarget'
import { formatRelativeTime } from '~/utils/relativeTime'
import { versionFiles, type WidgetFile } from '~/widgets/files'

const props = defineProps<{
  widgetId: string
  disabled?: boolean
  /** The widget has a conversation but no build yet: the main action takes you back
   *  to it. Leaving the chat for the widget view before the first build used to land
   *  here with no way back to the thread or the code. */
  resume?: boolean
}>()

const emit = defineEmits<{
  /** Switch this widget into the prompt composer (View.vue owns the view-mode
   *  state + focus emit, exactly like the old full-hero click did). */
  'create-prompt': []
  /** A starter code module was just written onto this widget — View.vue reloads
   *  the running code and flips back to 'ui'. */
  applied: []
}>()

const { t } = useI18n({ useScope: 'global' })
// The glow balls are blurred layers on an infinite animation. Every screen stays mounted,
// so without a gate an empty widget on a screen nobody is looking at (or in a hidden tab)
// kept animating them. Plain ref, not useTemplateRef — the latter breaks mountSuspended.
const rootEl = ref<HTMLElement | null>(null)
const onScreen = useInViewport(rootEl)
const { applyStarterCode, reshapeWidgetToPreset, workspaces, placeOwnWidget } = useDashboards()
const auth = useAuth()
const { openAuth } = useAuthModal()
const webAccess = useWebEmbedAccess()
const requiredWebPlan = computed(() => webAccess.planName('insert'))
const { library, loadLibrary } = useWidgetLibrary()
const { pictureFor, loadThumbnails } = useWidgetThumbnails()

// Only one starter action may run at a time (upload / embed submit); tiles
// disable themselves meanwhile so a double click can't apply code twice.
const busy = ref(false)
const interactionsDisabled = computed(() => !!props.disabled || busy.value)

async function runApply(input: { code: string; prompt: string; title?: string; files?: WidgetFile[] }) {
  if (interactionsDisabled.value) return
  busy.value = true
  try {
    const ok = await applyStarterCode(props.widgetId, input)
    if (ok) emit('applied')
  } finally {
    busy.value = false
  }
}

function onCreate() {
  if (interactionsDisabled.value) return
  emit('create-prompt')
}

// Spreadsheet / Document open their editor on a blank file (stored like any uploaded
// file) — no chat prompt.
async function onBlankFile(kind: 'sheet' | 'doc') {
  if (interactionsDisabled.value) return
  busy.value = true
  try {
    const file = kind === 'sheet'
      ? await blankSheetFile(t('widget.paletteStarter.sheetName'))
      : await blankDocFile(t('widget.paletteStarter.docName'))
    const pointer = await putAsset(file, { name: file.name })
    const ok = await applyStarterCode(props.widgetId, fileWidgetTree(pointer))
    if (ok) emit('applied')
    else notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } catch (err) {
    if (err instanceof AssetStoreError && err.code === 'signed-out') {
      if (!auth.isAuthenticated.value) openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
      return
    }
    notify({ level: 'error', title: assetErrorMessage(err, t, kind === 'sheet' ? 'xlsx' : 'docx'), force: true })
  } finally {
    busy.value = false
  }
}

// ---- Media tile: hidden file input. The file becomes one of THIS widget's own files
// (bytes in private storage, or on the device in privacy mode — see ~/widgets/assetStore)
// and the widget a File widget: the host's viewer, with an Edit button for the owner —
// images, video, MP3, PDF, Word and Excel alike. ----
const fileInputEl = ref<HTMLInputElement | null>(null)

function onMediaClick() {
  if (interactionsDisabled.value) return
  fileInputEl.value?.click()
}

async function onFileSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  input.value = ''
  if (!file) return
  if (!assetKindOf(file)) {
    notify({ level: 'warn', title: t('widget.emptyHeroMediaUnsupported'), force: true })
    return
  }
  if (interactionsDisabled.value) return
  busy.value = true
  try {
    const pointer = await putAsset(file, { name: file.name })
    const tree = fileWidgetTree(pointer)
    const ok = await applyStarterCode(props.widgetId, tree)
    if (ok) emit('applied')
    else notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } catch (err) {
    if (err instanceof AssetStoreError && err.code === 'signed-out') {
      // Claims can lag the live session by a beat — only prompt when truly signed out.
      if (!auth.isAuthenticated.value) openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
      return
    }
    notify({ level: 'error', title: assetErrorMessage(err, t, file.name), force: true })
  } finally {
    busy.value = false
  }
}

// ---- Camera tile: applies immediately — the actual permission prompt happens
// when the widget's own render() calls ctx.embed.camera(). ----
function onCamera() {
  void runApply({ code: cameraWidgetCode(), prompt: 'Camera' })
}

// ---- Library tile: swaps the grid for a square, scrollable gallery of the
// user's own saved widgets (most recent first — getLibrary() already sorts that
// way) so picking one writes its code straight onto THIS widget, same as the
// other starter tiles. The tile itself only appears once the library has at
// least one applyable widget — so we hydrate on mount (same shared store as
// LibraryPanel) instead of waiting for a click. Never opens the side panel.
//
// Browse community sits beside it and opens a gallery of marketplace widgets.
// Picking one fills THIS widget the same way; it does not open the side panel. ----
const showLibraryGrid = ref(false)
const libraryLoading = ref(false)

/** A library entry's active (or latest) version — the one to reapply. */
function activeVersionOf(entry: LibraryEntry) {
  return entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions[entry.versions.length - 1]
}

// Drafts (a conversation with no build yet) have no code to apply, so they're
// filtered out — this gallery is "pick a widget", not "resume a chat".
const libraryWidgets = computed(() => (
  library.value
    .filter((entry) => !isDraftEntry(entry) && !!activeVersionOf(entry)?.code)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
))

/** Hide "Load my Library" until there's something to load. */
const hasLibraryWidgets = computed(() => libraryWidgets.value.length > 0)

onMounted(() => {
  // Made by the add palette's Website chip: start on the URL form, not the tiles.
  if (openEmbedFormFor.delete(props.widgetId)) openEmbedForm()
  libraryLoading.value = true
  void loadLibrary()
    .then(() => { void loadThumbnails() })
    .finally(() => { libraryLoading.value = false })
})

async function openLibraryGrid() {
  if (interactionsDisabled.value || !hasLibraryWidgets.value) return
  showEmbedForm.value = false
  showPhoneForm.value = false
  showLibraryGrid.value = true
  // Refresh in case the library changed since mount (save from another widget).
  libraryLoading.value = true
  try {
    await loadLibrary()
    void loadThumbnails()
  } finally {
    libraryLoading.value = false
  }
}

function closeLibraryGrid() {
  showLibraryGrid.value = false
}

const showCommunity = ref(false)

function openCommunity() {
  if (interactionsDisabled.value) return
  showCommunity.value = true
}

function onCommunityApplied() {
  showCommunity.value = false
  emit('applied')
}

async function onPickLibraryWidget(entry: LibraryEntry) {
  if (interactionsDisabled.value) return
  const version = activeVersionOf(entry)
  if (!version?.code) return
  await runApply({
    code: version.code,
    // The whole tree: a library entry archived from a multi-file widget copies across
    // intact instead of arriving as an index.js importing files that never came.
    files: versionFiles(version),
    prompt: version.prompt || entry.title,
    title: entry.title
  })
}

// ---- Embed tile: swaps the grid for a tiny inline URL form. ----
const showEmbedForm = ref(false)
// ---- Insert PC: open the picker in place of the tile grid, then write the PC
// starter code onto this widget once a machine is launched. ----
const showPcPicker = ref(false)
function openPcPicker() {
  showLibraryGrid.value = false
  showEmbedForm.value = false
  showPcPicker.value = true
}
async function onPcLaunched(e: { vmKey: string; os: VmOs; title: string }) {
  showPcPicker.value = false
  await runApply({ code: pcWidgetCode({ vmId: e.vmKey, os: e.os, title: e.title }), prompt: `PC: ${e.os}`, title: e.title })
}
const embedUrl = ref('')
const embedError = ref('')
const embedInputEl = ref<HTMLInputElement | null>(null)

function openEmbedForm() {
  if (interactionsDisabled.value) return
  showLibraryGrid.value = false
  showPhoneForm.value = false
  showEmbedForm.value = true
  embedUrl.value = ''
  embedError.value = ''
  // The form shows the plan lock until the plan is known; make sure it is asked for.
  void webAccess.ready()
  void loadWebSessions()
  void nextTick(() => embedInputEl.value?.focus())
}

// ---- Web-session history: every cloud browser this account's website widgets have
// had, under the URL field. One still on a canvas is Located (jump to it); a closed
// one is Reopened INTO this widget — same sign-ins, same last page — or removed. ----
interface WebSessionEntry {
  widgetId: string
  startUrl: string | null
  lastUrl: string | null
  title: string | null
  updatedAt: string
}
const webSessions = ref<WebSessionEntry[]>([])
const { ensureLoaded: ensureConnections, runtimeConnFor } = useConnections()

/** The user's own Browserbase key, when connected: it picks THEIR history, not ours. */
function browserbaseKeyBody(): Record<string, unknown> {
  const conn = runtimeConnFor('browserbase')
  return conn?.apiKey?.trim() ? { browserbase: { apiKey: conn.apiKey, projectId: conn.meta?.projectId } } : {}
}

function sessionsOp<T>(body: Record<string, unknown>): Promise<T> {
  return postEmbedJson<T>('/api/embeds/web/sessions', { ...body, ...browserbaseKeyBody() })
}

async function loadWebSessions() {
  // Signed out answers 401, which lands below as an empty list.
  try {
    await ensureConnections()
    webSessions.value = (await sessionsOp<{ sessions?: WebSessionEntry[] }>({ op: 'list' })).sessions ?? []
  } catch {
    // No history is an empty list, not an error: the URL field still works.
    webSessions.value = []
  }
}

/** Widgets on one of this account's canvases right now. */
const onCanvas = computed(() => new Set(
  finderEntries(workspaces.value.filter((ws) => ws.id !== COLLAB_WORKSPACE_ID)).map((e) => e.widgetId)
))

const sessionRows = computed(() => webSessions.value
  .filter((s) => s.widgetId !== props.widgetId && (s.lastUrl || s.startUrl))
  .map((s) => ({ ...s, url: (s.lastUrl || s.startUrl)!, open: onCanvas.value.has(s.widgetId) })))

function sessionAge(at: string): string {
  return formatRelativeTime(at, Date.now(), { now: t('widget.app.data.justNow') })
}

async function locateSession(widgetId: string) {
  await placeOwnWidget(widgetId)
}

async function reopenSession(entry: WebSessionEntry) {
  if (busy.value || !entry.startUrl) return
  // Hand the closed widget's browser to THIS one first, so its very first open runs in
  // that context (the sign-ins) and resumes on the page it was left on.
  let moved = false
  try {
    moved = (await sessionsOp<{ moved?: boolean }>({ op: 'reopen', from: entry.widgetId, to: props.widgetId })).moved === true
  } catch {
    moved = false
  }
  if (!moved) {
    notify({ level: 'error', title: t('widget.emptyHeroHistoryReopenFailed'), force: true })
    return
  }
  const title = embedWidgetTitle(entry.startUrl)
  await runApply({ code: embedWidgetCode({ url: entry.startUrl, title }), prompt: `Embed: ${entry.startUrl}`, title })
  showEmbedForm.value = false
}

async function forgetSession(widgetId: string) {
  webSessions.value = webSessions.value.filter((s) => s.widgetId !== widgetId)
  try {
    await sessionsOp({ op: 'forget', widgetId })
  } catch {
    void loadWebSessions()
  }
}

// ---- Phone tile: swaps the grid for the create form (a number from a country,
// or the Android device alone; then the terms). The server creates the phone; this
// widget gets the starter module that shows it, and the box is reshaped to a
// handset. A signed-out click asks to sign in, like
// the photo tile; the form itself shows the plan lock. ----
const showPhoneForm = ref(false)
const phones = usePhones()

function openPhoneForm() {
  if (interactionsDisabled.value) return
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    notify({ level: 'info', title: t('phones.create.signIn'), force: true })
    return
  }
  showLibraryGrid.value = false
  showEmbedForm.value = false
  showPhoneForm.value = true
}

function cancelPhoneForm() {
  showPhoneForm.value = false
}

async function onPhoneCreated(created: { id: string; withNumber: boolean; countryCode: string | null; countryName: string | null }) {
  const title = created.withNumber && created.countryName ? phoneWidgetTitle(created.countryName) : ANDROID_WIDGET_TITLE
  busy.value = true
  let ok = false
  try {
    ok = await applyStarterCode(props.widgetId, {
      code: phoneWidgetCode({ phoneId: created.id }),
      prompt: created.withNumber && created.countryName ? `Phone: ${created.countryName}` : ANDROID_WIDGET_TITLE,
      title
    })
  } finally {
    busy.value = false
  }
  if (!ok) {
    // The phone exists but nothing shows it: release it rather than leave a
    // number renting behind a widget that cannot be reached.
    try {
      await phones.remove(created.id)
    } catch {
      // Best-effort; the server's teardown sweep is the backstop.
    }
    notify({ level: 'error', title: t('phones.create.orphaned'), force: true })
    showPhoneForm.value = false
    return
  }
  reshapeWidgetToPreset(undefined, props.widgetId, 'phone')
  showPhoneForm.value = false
  emit('applied')
}

function cancelEmbedForm() {
  showEmbedForm.value = false
  embedUrl.value = ''
  embedError.value = ''
}

async function confirmEmbedForm() {
  if (busy.value) return
  if (!webAccess.canInsert.value) await webAccess.ready()
  if (!webAccess.canInsert.value) {
    webAccess.promptUpgrade()
    return
  }
  const url = parseEmbedUrl(embedUrl.value)
  if (!url) {
    embedError.value = t('widget.emptyHeroEmbedInvalid')
    return
  }
  embedError.value = ''
  const title = embedWidgetTitle(url)
  await runApply({
    code: embedWidgetCode({ url, title }),
    prompt: `Embed: ${url}`,
    title
  })
  showEmbedForm.value = false
}

function onEmbedKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault()
    void confirmEmbedForm()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    cancelEmbedForm()
  }
}

// The accent pool + random helpers live in ~/utils/dashboard/chartScenes so the
// orbs and the add-palette CTA share one hue list.
const GLOW_COLORS = SCENE_COLORS

function randomDrift(max: number) {
  return {
    x: `${randomBetween(-max, max)}px`,
    y: `${randomBetween(-max, max)}px`,
  }
}

const BALL_COUNTS = [3, 4, 5] as const

function glowSize(index: number) {
  return 110 + index * 55
}

function glowBlur(index: number) {
  return 26 + index * 10
}

const ballCount = BALL_COUNTS[Math.floor(Math.random() * BALL_COUNTS.length)]!

const glowBalls = Array.from({ length: ballCount }, (_, index) => {
  const maxDrift = 22 + index * 14
  const d1 = randomDrift(maxDrift)
  const d2 = randomDrift(maxDrift)
  const d3 = randomDrift(maxDrift)
  return {
    color: pickRandom(GLOW_COLORS),
    left: randomBetween(2, 78),
    top: randomBetween(2, 78),
    size: glowSize(index),
    blur: glowBlur(index),
    duration: randomBetween(4, 8),
    delay: randomBetween(0, 2),
    d1,
    d2,
    d3,
  }
})

const ctaGradient = {
  from: pickRandom(GLOW_COLORS),
  to: pickRandom(GLOW_COLORS),
}
</script>

<template>
  <div
    ref="rootEl"
    class="empty-hero relative flex h-full w-full flex-col items-center gap-3 overflow-x-hidden px-4 py-4 text-center"
    :class="[
      showLibraryGrid ? 'min-h-0 justify-start overflow-hidden' : 'justify-center overflow-y-auto',
      onScreen ? '' : 'empty-hero--idle'
    ]"
  >
    <span
      v-for="(ball, index) in glowBalls"
      :key="index"
      class="empty-hero-glow"
      aria-hidden="true"
      :style="{
        left: `${ball.left}%`,
        top: `${ball.top}%`,
        background: ball.color,
        width: `${ball.size}px`,
        height: `${ball.size}px`,
        filter: `blur(${ball.blur}px)`,
        '--glow-dx1': ball.d1.x,
        '--glow-dy1': ball.d1.y,
        '--glow-dx2': ball.d2.x,
        '--glow-dy2': ball.d2.y,
        '--glow-dx3': ball.d3.x,
        '--glow-dy3': ball.d3.y,
        animationDuration: `${ball.duration}s`,
        animationDelay: `${ball.delay}s`,
      }"
    />

    <div class="empty-hero-copy relative flex max-w-[20rem] flex-col items-center gap-1">
      <h3 class="empty-hero-title text-base font-bold tracking-tight sm:text-xl">
        {{ $t('widget.emptyHeroTitle') }}
      </h3>
      <p class="text-[11px] leading-relaxed text-muted sm:text-xs">
        {{ $t('widget.emptyHeroSubtitle') }}
      </p>
    </div>

    <input
      ref="fileInputEl"
      type="file"
      :accept="ASSET_ACCEPT"
      class="hidden"
      :disabled="interactionsDisabled"
      @change="onFileSelected"
    >

    <!-- Inline URL form: replaces the tile grid while inserting a website. A free
         account still gets this form (see the module doc for why) — what changes
         is what's inside it: a field when they can use it, the plan when they
         can't, always with a button that goes there. -->
    <div
      v-if="showEmbedForm"
      class="empty-hero-embed-form relative flex w-full max-w-[16rem] flex-col gap-1.5"
    >
      <template v-if="webAccess.canInsert.value">
        <input
          ref="embedInputEl"
          v-model="embedUrl"
          type="url"
          inputmode="url"
          autocomplete="off"
          :placeholder="$t('widget.emptyHeroEmbedPlaceholder')"
          :aria-label="$t('widget.emptyHeroEmbed')"
          :disabled="busy"
          class="w-full rounded-lg border border-default bg-elevated/40 px-2.5 py-1.5 text-xs text-highlighted outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          @keydown="onEmbedKeydown"
        >
        <p v-if="embedError" class="text-left text-[11px] text-error">{{ embedError }}</p>
        <div class="flex items-center justify-end gap-1.5">
          <button
            type="button"
            class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :disabled="busy"
            @click="cancelEmbedForm"
          >
            {{ $t('widget.emptyHeroEmbedCancel') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-primary px-3 py-1 text-[11px] font-medium text-inverted transition-colors hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-50"
            :disabled="busy"
            @click="confirmEmbedForm"
          >
            {{ $t('widget.emptyHeroEmbedConfirm') }}
          </button>
        </div>

        <!-- Recent web sessions: Locate one still on a canvas, Reopen a closed one here. -->
        <div v-if="sessionRows.length" class="mt-1 flex flex-col gap-1 border-t border-default pt-1.5 text-left" data-testid="web-history">
          <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ $t('widget.emptyHeroHistoryTitle') }}</p>
          <ul class="max-h-40 space-y-0.5 overflow-y-auto">
            <li
              v-for="s in sessionRows"
              :key="s.widgetId"
              class="flex items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-elevated/60"
            >
              <LibrarySiteIcon :url="s.url" size="xs" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-[11px] text-highlighted">{{ s.title || siteHost(s.url) }}</p>
                <p class="truncate text-[10px] text-muted">{{ siteHost(s.url) }} · {{ sessionAge(s.updatedAt) }}</p>
              </div>
              <button
                type="button"
                class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium text-primary transition-colors hover:bg-primary/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50"
                :disabled="busy"
                @click="s.open ? locateSession(s.widgetId) : reopenSession(s)"
              >
                {{ s.open ? $t('widget.emptyHeroHistoryLocate') : $t('widget.emptyHeroHistoryReopen') }}
              </button>
              <button
                v-if="!s.open"
                type="button"
                class="shrink-0 rounded-full p-0.5 text-muted transition-colors hover:bg-elevated hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                :aria-label="$t('widget.emptyHeroHistoryRemove')"
                :title="$t('widget.emptyHeroHistoryRemove')"
                @click="forgetSession(s.widgetId)"
              >
                <UIcon name="i-lucide-x" class="size-3" />
              </button>
            </li>
          </ul>
        </div>
      </template>

      <!-- Locked: no field to fail on, just what it costs and a way there. -->
      <div v-else class="flex flex-col items-center gap-2 py-1 text-center">
        <ThemesTierMark tier="supporter" :size="22" />
        <p class="text-xs font-semibold text-highlighted">
          {{ $t('widget.emptyHeroEmbedLockedTitle', { tier: requiredWebPlan }) }}
        </p>
        <p class="max-w-[14rem] text-[11px] leading-relaxed text-muted">
          {{ $t('widget.emptyHeroEmbedLockedBody') }}
        </p>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="cancelEmbedForm"
          >
            {{ $t('widget.emptyHeroEmbedCancel') }}
          </button>
          <button
            type="button"
            class="rounded-full bg-primary px-3 py-1 text-[11px] font-medium text-inverted transition-colors hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            @click="webAccess.promptUpgrade()"
          >
            {{ $t('widget.emptyHeroEmbedSeePlans') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Phone form: number-or-device, country (numbers only), terms; then the
         server creates the phone and the starter module lands on this widget
         (see onPhoneCreated). -->
    <PhonesPhoneCreateForm
      v-else-if="showPhoneForm"
      :widget-id="widgetId"
      :disabled="interactionsDisabled"
      @created="onPhoneCreated"
      @cancel="cancelPhoneForm"
    />

    <!-- Library gallery: replaces the tile grid with a square, scrollable
         gallery of the user's own saved widgets — never opens the side panel,
         stays inside this widget's box (scroll down for older widgets). The
         scrollport is a wrapper around the grid so max-height never compresses
         row heights into the stacked-sliver look. -->
    <div
      v-else-if="showLibraryGrid"
      class="empty-hero-library relative flex min-h-0 w-full max-w-[20rem] flex-1 flex-col gap-1.5"
    >
      <button
        type="button"
        class="flex w-fit shrink-0 items-center gap-1 rounded-full px-1.5 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        @click="closeLibraryGrid"
      >
        <UIcon name="i-lucide-arrow-left" class="size-3.5" />
        {{ $t('widget.emptyHeroLibraryBack') }}
      </button>

      <div v-if="libraryLoading" class="grid grid-cols-3 gap-1.5">
        <USkeleton v-for="n in 6" :key="n" class="aspect-[9/16] w-full rounded-xl" />
      </div>

      <div v-else-if="!libraryWidgets.length" class="flex flex-col items-center gap-2 px-4 py-6 text-center">
        <UIcon name="i-lucide-library" class="size-5 text-dimmed" />
        <p class="text-[11px] leading-relaxed text-muted">{{ $t('widget.emptyHeroLibraryEmpty') }}</p>
      </div>

      <div v-else class="empty-hero-library-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
        <!-- Phone cards (main.css → "Phone cards"): the capture fitted over a blur
             of itself, or generated art; the name on a sliver of frosted glass. -->
        <div class="empty-hero-library-grid grid grid-cols-3 content-start gap-1.5">
          <UTooltip
            v-for="(entry, index) in libraryWidgets"
            :key="entry.id"
            :text="entry.title"
          >
            <button
              type="button"
              class="empty-hero-library-tile phone-card group relative aspect-[9/16] w-full min-w-0 overflow-hidden rounded-xl bg-elevated focus:outline-none disabled:pointer-events-none disabled:opacity-40"
              :style="{ '--d': `${Math.min(index, 11) * 30}ms` }"
              :disabled="interactionsDisabled"
              @click="onPickLibraryWidget(entry)"
            >
              <template v-if="pictureFor(entry.id)">
                <img
                  :src="pictureFor(entry.id)"
                  alt=""
                  aria-hidden="true"
                  class="phone-backdrop absolute inset-0 h-full w-full object-cover"
                  loading="lazy"
                >
                <img
                  :src="pictureFor(entry.id)"
                  :alt="entry.title"
                  class="absolute inset-0 h-full w-full object-contain"
                  loading="lazy"
                >
              </template>
              <span
                v-else
                class="absolute inset-0 flex items-center justify-center pb-6"
                :style="{ background: textTileBackground(entry.id) }"
              >
                <span class="flex size-9 items-center justify-center rounded-full bg-white/18 ring-1 ring-white/35">
                  <UIcon name="i-lucide-box" class="size-4 text-white" />
                </span>
              </span>
              <span class="phone-glass pointer-events-none absolute inset-x-1 bottom-1 truncate rounded-lg px-1.5 py-1 text-left text-[10px] font-semibold leading-tight text-white">
                {{ entry.title }}
              </span>
            </button>
          </UTooltip>
        </div>
      </div>
    </div>

    <!-- Insert PC picker: replaces the tile grid while choosing/launching a PC. -->
    <WidgetsPcPicker
      v-else-if="showPcPicker"
      class="min-h-0 w-full max-w-[20rem] flex-1"
      @launched="onPcLaunched"
      @cancel="showPcPicker = false"
    />

    <!-- Starter tiles: the primary "create from prompt" CTA up top, then
         library/community and the direct starters below. -->
    <div v-else class="empty-hero-tiles relative flex w-full max-w-[20rem] flex-col gap-1.5">
      <button
        type="button"
        class="empty-hero-tile empty-hero-tile--cta flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
        :class="disabled ? 'border-default text-dimmed' : 'empty-hero-tile--cta-live'"
        :style="disabled ? undefined : {
          '--empty-hero-cta-from': ctaGradient.from,
          '--empty-hero-cta-to': ctaGradient.to,
        }"
        :disabled="interactionsDisabled"
        @click="onCreate"
      >
        <UIcon :name="resume ? 'i-lucide-messages-square' : 'i-lucide-wand-sparkles'" class="empty-hero-cta-icon size-4" />
        <span class="empty-hero-cta-label" data-testid="empty-hero-cta">{{ resume ? $t('widget.emptyHeroResume') : $t('widget.emptyHeroCreate') }}</span>
      </button>

      <div
        class="grid gap-1.5"
        :class="hasLibraryWidgets ? 'grid-cols-2' : 'grid-cols-1'"
      >
        <button
          v-if="hasLibraryWidgets"
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="openLibraryGrid"
        >
          <UIcon name="i-lucide-library" class="size-4 shrink-0" />
          <span class="truncate">{{ $t('widget.emptyHeroLibrary') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11px] font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="openCommunity"
        >
          <UIcon name="i-lucide-users" class="size-4 shrink-0 text-primary" />
          <span class="truncate">{{ $t('widget.emptyHeroCommunity') }}</span>
        </button>
      </div>

      <div class="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="onMediaClick"
        >
          <UIcon name="i-lucide-files" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.emptyHeroMedia') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="onCamera"
        >
          <UIcon name="i-lucide-camera" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.emptyHeroCamera') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="openEmbedForm"
        >
          <UIcon name="i-lucide-globe" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.emptyHeroEmbed') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="onBlankFile('sheet')"
        >
          <UIcon name="i-lucide-table" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.paletteStarter.spreadsheet') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="onBlankFile('doc')"
        >
          <UIcon name="i-lucide-file-text" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.paletteStarter.document') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="openPhoneForm"
        >
          <UIcon name="i-lucide-smartphone" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ t('phones.tile') }}</span>
        </button>

        <button
          type="button"
          class="empty-hero-tile empty-hero-tile--secondary flex flex-col items-center justify-center gap-0.5 rounded-xl border px-2 py-2 text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:pointer-events-none disabled:opacity-40"
          :disabled="interactionsDisabled"
          @click="openPcPicker"
        >
          <UIcon name="i-lucide-monitor" class="size-4" />
          <span class="text-[11px] font-medium leading-tight">{{ $t('widget.emptyHeroPc') }}</span>
        </button>
      </div>

    </div>

    <WidgetsCommunityBrowse
      v-if="showCommunity"
      :widget-id="widgetId"
      @close="showCommunity = false"
      @applied="onCommunityApplied"
    />
  </div>
</template>

<style scoped>
.empty-hero {
  animation: empty-hero-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
  /* SIZE, not inline-size: what the pitch has to answer here is how SHORT the box is,
     and the hero's own height is handed to it by the widget body (h-full inside a
     definite-height column), so containing it costs nothing. */
  container: widget-hero / size;
}

/* A box dragged down to a few rows: the pitch is what goes, the tiles are what the
   box is for. Losing the copy beats scrolling the only controls out of reach. */
@container widget-hero (max-height: 13rem) {
  .empty-hero-copy p {
    display: none;
  }
}

@container widget-hero (max-height: 9rem) {
  .empty-hero-copy {
    display: none;
  }

  .empty-hero-tile {
    padding-block: 0.3rem;
  }
}

/* A box dragged narrow: two columns of tiles become one line of icons rather than
   four cramped labels. */
@container widget-hero (max-width: 13rem) {
  .empty-hero-tile span:not(.empty-hero-cta-label) {
    display: none;
  }
}

@keyframes empty-hero-in {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.empty-hero-glow {
  position: absolute;
  border-radius: 999px;
  opacity: 0.35;
  pointer-events: none;
  will-change: transform;
  animation: empty-hero-glow-drift ease-in-out infinite;
}

/* Off-screen / hidden tab: park the drift (kept mounted, so it resumes without a jump). */
.empty-hero--idle .empty-hero-glow {
  animation-play-state: paused;
}

@keyframes empty-hero-glow-drift {
  0%,
  100% {
    transform: translate(0, 0);
  }
  25% {
    transform: translate(var(--glow-dx1), var(--glow-dy1));
  }
  50% {
    transform: translate(var(--glow-dx2), var(--glow-dy2));
  }
  75% {
    transform: translate(var(--glow-dx3), var(--glow-dy3));
  }
}

.empty-hero-title {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.08s both;
}

.empty-hero-copy p {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.14s both;
}

.empty-hero-tiles,
.empty-hero-embed-form,
.empty-hero-library {
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.2s both;
}

/* Keep the phone cards from collapsing when the scrollport is height-constrained —
   aspect-ratio alone can lose to grid row compression under max-height. Their rim
   is a box-shadow on the shared phone card, so ring utilities can't draw it. */
.empty-hero-library-tile {
  aspect-ratio: 9 / 16;
  box-shadow: 0 0 0 1px var(--ui-border);
}

.empty-hero-library-tile:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 8px 18px -10px rgb(0 0 0 / 0.45);
}

.empty-hero-library-tile:focus-visible {
  box-shadow: 0 0 0 2px var(--ui-primary);
}

@keyframes copy-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* Secondary tiles sit over the drifting glow balls — a solid elevated fill,
   accented border, and highlighted ink keep them readable without competing
   with the gradient CTA above. */
.empty-hero-tile--secondary {
  border-color: var(--ui-border-accented);
  background-color: color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  color: var(--ui-text-highlighted);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.empty-hero-tile--secondary:not(:disabled):hover,
.empty-hero-tile--secondary:not(:disabled):focus-visible {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border-accented));
  background-color: var(--ui-bg-elevated);
}

.empty-hero-tile--cta-live {
  border-color: transparent;
  background:
    linear-gradient(
      color-mix(in srgb, var(--empty-hero-cta-from) 14%, transparent),
      color-mix(in srgb, var(--empty-hero-cta-to) 14%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) border-box;
}

.empty-hero-cta-icon,
.empty-hero-cta-label {
  color: #fff;
}

.empty-hero-tile--cta-live:not(:disabled):hover,
.empty-hero-tile--cta-live:not(:disabled):focus-visible {
  background:
    linear-gradient(
      color-mix(in srgb, var(--empty-hero-cta-from) 24%, transparent),
      color-mix(in srgb, var(--empty-hero-cta-to) 24%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) border-box;
}


/* ── Polish pass: gradient title, glass tiles with a per-tile accent, shimmering CTA ── */
.empty-hero-title {
  background: linear-gradient(100deg, var(--ui-text-highlighted) 30%, var(--empty-hero-cta-from, var(--ui-primary)), var(--empty-hero-cta-to, var(--ui-primary)));
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: copy-in 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.08s both, empty-hero-title-pan 8s ease-in-out infinite alternate;
}

@keyframes empty-hero-title-pan {
  to { background-position: 100% 0; }
}

.empty-hero-tile {
  position: relative;
  overflow: hidden;
  isolation: isolate;
}

.empty-hero-tile--secondary {
  --tile-hue: var(--ui-primary);
  border-radius: 0.9rem;
  border-color: color-mix(in oklch, white 10%, transparent);
  background:
    linear-gradient(160deg, color-mix(in oklch, white 9%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 12%, transparent), 0 4px 14px -6px rgb(0 0 0 / 0.5);
  backdrop-filter: blur(14px) saturate(1.4);
  -webkit-backdrop-filter: blur(14px) saturate(1.4);
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.25s ease, border-color 0.2s ease;
  animation: copy-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) calc(0.28s + var(--i, 0) * 45ms) both;
}

/* The accent glow that rises from under the tile on hover. */
.empty-hero-tile--secondary::before {
  content: '';
  position: absolute;
  inset: auto -20% -70% -20%;
  height: 90%;
  z-index: -1;
  background: radial-gradient(closest-side, var(--tile-hue), transparent);
  opacity: 0;
  transform: translateY(20%);
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.empty-hero-tile--secondary:not(:disabled):hover,
.empty-hero-tile--secondary:not(:disabled):focus-visible {
  transform: translateY(-2px);
  border-color: color-mix(in oklch, var(--tile-hue) 60%, transparent);
  background-color: transparent;
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 18%, transparent), 0 10px 24px -10px var(--tile-hue);
}

.empty-hero-tile--secondary:not(:disabled):hover::before,
.empty-hero-tile--secondary:not(:disabled):focus-visible::before {
  opacity: 0.35;
  transform: none;
}

.empty-hero-tile--secondary:not(:disabled):active {
  transform: translateY(0) scale(0.97);
}

/* Icons sit in a tinted chip that pops on hover. */
.empty-hero-tile--secondary > span:first-child {
  box-sizing: content-box;
  padding: 0.3rem;
  border-radius: 0.6rem;
  color: var(--tile-hue);
  background: color-mix(in oklch, var(--tile-hue) 16%, transparent);
  transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), background-color 0.2s ease;
}

.empty-hero-tile--secondary:not(:disabled):hover > span:first-child {
  transform: scale(1.14) rotate(-6deg);
  background: color-mix(in oklch, var(--tile-hue) 28%, transparent);
}

/* One hue per tile, in DOM order of the secondary grids. */
.empty-hero-tiles > div:nth-of-type(1) > .empty-hero-tile:nth-child(1) { --tile-hue: #a78bfa; --i: 0; }
.empty-hero-tiles > div:nth-of-type(1) > .empty-hero-tile:nth-child(2) { --tile-hue: #34d399; --i: 1; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(1) { --tile-hue: #fb923c; --i: 2; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(2) { --tile-hue: #f472b6; --i: 3; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(3) { --tile-hue: #38bdf8; --i: 4; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(4) { --tile-hue: #4ade80; --i: 5; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(5) { --tile-hue: #facc15; --i: 6; }
.empty-hero-tiles > div:nth-of-type(2) > .empty-hero-tile:nth-child(6) { --tile-hue: #c084fc; --i: 7; }

/* CTA: bigger, glowing, with a light sweep. */
.empty-hero-tile--cta {
  padding-block: 0.8rem;
  font-size: 0.8125rem;
  font-weight: 600;
  border-radius: 0.9rem;
  transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.25s ease;
}

.empty-hero-tile--cta-live {
  background:
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) padding-box,
    linear-gradient(135deg, var(--empty-hero-cta-from), var(--empty-hero-cta-to)) border-box;
  box-shadow: 0 8px 28px -8px var(--empty-hero-cta-to), inset 0 1px 0 rgb(255 255 255 / 0.35);
}

.empty-hero-tile--cta-live::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(105deg, transparent 35%, rgb(255 255 255 / 0.35) 50%, transparent 65%);
  transform: translateX(-120%);
  animation: empty-hero-sheen 3.6s ease-in-out 1s infinite;
}

@keyframes empty-hero-sheen {
  0%, 55% { transform: translateX(-120%); }
  100% { transform: translateX(120%); }
}

.empty-hero-tile--cta-live:not(:disabled):hover,
.empty-hero-tile--cta-live:not(:disabled):focus-visible {
  transform: translateY(-2px) scale(1.015);
  box-shadow: 0 14px 36px -8px var(--empty-hero-cta-to), inset 0 1px 0 rgb(255 255 255 / 0.45);
}

.empty-hero-tile--cta-live:hover .empty-hero-cta-icon {
  animation: empty-hero-wiggle 0.6s ease;
}

@keyframes empty-hero-wiggle {
  25% { transform: rotate(-14deg) scale(1.15); }
  60% { transform: rotate(10deg) scale(1.1); }
}

@media (prefers-reduced-motion: reduce) {
  .empty-hero,
  .empty-hero-title,
  .empty-hero-tile,
  .empty-hero-tile--cta-live::after,
  .empty-hero-copy p,
  .empty-hero-tiles,
  .empty-hero-embed-form,
  .empty-hero-library,
  .empty-hero-glow {
    animation: none !important;
  }
}
</style>

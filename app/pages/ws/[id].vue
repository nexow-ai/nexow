<script setup lang="ts">
// A widget sent privately to ONE person (0156 widget_direct_shares). The link
// travels as an ordinary DM — the mobile app's "Send privately" writes
// `<title>\n<origin>/ws/<share-id>` — so this is the page that link opens.
//
// It is the restricted-access half of /p/[id] and /r/[id] with no public half:
// there is no anonymous snapshot to render, because the row is readable by its
// sender and its recipient only. So the page is client-only (routeRules), never
// indexed, and everything it shows comes through the viewer's own session:
//
//   signed out        → ask to sign in; the auth modal keeps us on this path,
//                       and the share loads the moment a session appears.
//   not a party       → the same "not available" as a share taken back. RLS
//                       cannot tell them apart and neither should the page.
//   the recipient     → who sent it, its title, "Run" (the snapshot, inline,
//                       without adding anything), its code folded away, and
//                       "Add to my widgets" (accept_widget_share). Nothing is
//                       added until that button: a share is an offer.
//   the sender        → the same card, "Sent to <name>", and "Run": their own
//                       widget on the canvas while it still exists, otherwise
//                       the snapshot they sent, inline.
//
// Neither sees the sender's prompt. It is the sender's private intent, not
// something the widget needs to run, and 0158 stops the share carrying it at
// all; this page does not even select the column, so it reads the same with
// or without 0158 applied. The CODE stays readable (folded by default): it is
// what runs on the recipient's device, so hiding it would protect nothing and
// would take away the one way to check a widget before adding it.
//
// Adding files a copy server-side and then opens the canvas at
// `/?widget=<new id>`, which places that widget on the current screen (see
// docs/deep-links.md). That navigation is a full page load on purpose: the
// deep-link engine binds when the app boots on `/`, not on a client-side hop.
import { notify } from '~/utils/notify'
import { versionFiles, type WidgetFile } from '~/widgets/files'
import {
  fileShareLocally,
  useWidgetDirectShare,
  WidgetShareError,
  type WidgetDirectShare,
  type WidgetShareProblem,
  type WidgetShareSender
} from '~/composables/share/useWidgetDirectShare'

const route = useRoute()
const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { load, accept, hasOwnWidget } = useWidgetDirectShare()
// The same store the notification row and the message card read, so a refusal
// given here is what they show too.
const invites = useWidgetShareInvites()

const shareId = computed(() => String(route.params.id ?? ''))
const signedIn = computed(() => auth.isAuthenticated.value && !!auth.userId.value)

const share = ref<WidgetDirectShare | null>(null)
const loading = ref(false)
/** Loaded, and there is nothing this viewer may see. */
const missing = ref(false)
const problem = ref<WidgetShareProblem | null>(null)
const adding = ref(false)
const declining = ref(false)
/** Declined from this device: the row is gone, but it was the viewer's doing. */
const declined = computed(() => invites.declinedIds.value.includes(shareId.value))
const codeOpen = ref(false)
/** The share's snapshot is running inline. */
const running = ref(false)
/** Looking for the sender's original before running anything. */
const launching = ref(false)

let loadSeq = 0
async function refresh() {
  const id = shareId.value
  if (!signedIn.value || !id) return
  const seq = ++loadSeq
  loading.value = true
  problem.value = null
  missing.value = false
  running.value = false
  codeOpen.value = false
  try {
    const row = await load(id)
    if (seq !== loadSeq) return
    share.value = row
    missing.value = !row
  } catch (error) {
    if (seq !== loadSeq) return
    share.value = null
    problem.value = error instanceof WidgetShareError ? error.problem : 'other'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

// Load on arrival, on a different share, and when sign-in completes on this
// page (the modal, or an OAuth return to this same path).
watch([shareId, signedIn], () => { void refresh() }, { immediate: true })

const mine = computed(() => !!share.value && share.value.senderId === auth.userId.value)
const accepted = computed(() => !!share.value?.acceptedWidgetId)

function personName(person: WidgetShareSender | null): string {
  return person?.display_name || person?.username || t('community.post.unnamed')
}
const senderName = computed(() => personName(share.value?.sender ?? null))
const recipientName = computed(() => personName(share.value?.recipient ?? null))
const byline = computed(() => mine.value
  ? t('community.widgetSharePage.fromYou')
  : t('community.widgetSharePage.from', { name: senderName.value }))

const sentOn = computed(() => {
  const at = share.value?.createdAt
  if (!at) return ''
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return t('community.widgetSharePage.sentOn', {
    date: date.toLocaleDateString(locale.value, { year: 'numeric', month: 'short', day: 'numeric' })
  })
})

const codeSummary = computed(() => {
  const code = share.value?.code ?? ''
  return t('community.widgetSharePage.codeSummary', {
    lines: code ? code.split('\n').length : 0,
    files: Math.max(1, share.value?.files.length ?? 0)
  })
})

const snapshotFiles = computed<WidgetFile[]>(() => versionFiles({
  code: share.value?.code ?? '',
  files: (share.value?.files ?? []) as WidgetFile[]
}))

/**
 * Run the widget from the share. The sender gets their own widget on the canvas
 * (`/?widget=<id>` focuses it, or places it on the current screen) while it
 * still exists — the live thing, with its state — and the snapshot they sent
 * otherwise. The recipient always gets the snapshot, inline, which adds nothing
 * to their account. A second press closes the inline run.
 */
async function onRun() {
  const current = share.value
  if (!current || launching.value) return
  if (running.value) {
    running.value = false
    return
  }
  if (mine.value && current.sourceWidgetId) {
    launching.value = true
    try {
      if (await hasOwnWidget(current.sourceWidgetId)) {
        await navigateTo(`/?widget=${encodeURIComponent(current.sourceWidgetId)}`, { external: true })
        return
      }
    } catch {
      notify({ level: 'error', title: t('community.widgetSharePage.runFailed') })
      return
    } finally {
      launching.value = false
    }
  }
  running.value = true
}

const problemText = computed(() => {
  switch (problem.value) {
    case 'unavailable': return t('community.widgetSharePage.unavailable')
    case 'network': return t('community.widgetSharePage.network')
    default: return t('community.widgetSharePage.error')
  }
})

async function onAdd() {
  const current = share.value
  if (!current || adding.value) return
  adding.value = true
  try {
    const widgetId = await accept(current.id)
    await fileShareLocally(widgetId, current)
    await navigateTo(`/?widget=${encodeURIComponent(widgetId)}`, { external: true })
  } catch (error) {
    const kind = error instanceof WidgetShareError ? error.problem : 'other'
    if (kind === 'notFound') {
      share.value = null
      missing.value = true
    } else if (kind === 'signedOut') {
      openAuth('email')
    } else {
      const description = kind === 'unavailable'
        ? t('community.widgetSharePage.unavailable')
        : kind === 'network' ? t('community.widgetSharePage.network') : undefined
      notify({
        level: 'error',
        title: t('community.widgetSharePage.addFailed'),
        ...(description ? { description } : {})
      })
    }
  } finally {
    adding.value = false
  }
}

/** Decline: the recipient deletes the share (the parties' delete policy). */
async function onDecline() {
  const current = share.value
  if (!current || declining.value || adding.value) return
  declining.value = true
  try {
    await invites.ensure(current.id)
    const answer = await invites.decline(current.id)
    if (answer.ok || answer.problem === 'notFound') {
      share.value = null
      missing.value = true
      return
    }
    notify({
      level: 'error',
      title: t('community.widgetInvite.declineFailed'),
      ...(answer.problem === 'network' ? { description: t('community.widgetSharePage.network') } : {})
    })
  } finally {
    declining.value = false
  }
}

const headerTitle = computed(() => share.value?.title ?? t('community.widgetSharePage.title'))

useHead(() => ({
  title: share.value
    ? t('community.widgetSharePage.pageTitle', { title: share.value.title })
    : t('community.widgetSharePage.title'),
  // Private by construction: never indexed, never followed. (routeRules also
  // sends X-Robots-Tag, and robots.txt disallows /ws/.)
  meta: [{ name: 'robots', content: 'noindex,nofollow' }]
}))
</script>

<template>
  <main class="flex min-h-dvh flex-col bg-default text-default">
    <header class="grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-default bg-default/95 px-3 sm:px-6">
      <div class="flex min-w-0 items-center gap-3">
        <UButton
          to="/"
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0 font-medium"
          :aria-label="t('community.publicPage.dashboard')"
        >
          <span class="hidden sm:inline">{{ t('community.publicPage.dashboard') }}</span>
        </UButton>
        <div class="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <div class="flex min-w-0 items-center gap-2">
          <UiNexowMarkIcon size="sm" class="shrink-0 text-highlighted" />
          <h1 class="truncate text-sm font-semibold text-highlighted">{{ headerTitle }}</h1>
        </div>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <AccountProfileHeaderMenu v-if="auth.isAuthenticated.value" />
        <UButton
          v-else
          icon="i-lucide-log-in"
          color="primary"
          variant="solid"
          size="xs"
          @click="openAuth('email')"
        >
          {{ t('community.widgetSharePage.signIn') }}
        </UButton>
      </div>
    </header>

    <div class="mx-auto w-full max-w-xl flex-1 px-3 py-6 sm:px-6 sm:py-10">
      <!-- Signed out: the share exists only for its two parties -->
      <div v-if="!signedIn" data-state="signed-out" class="flex flex-col items-center gap-3 py-16 text-center">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UIcon name="i-lucide-lock" class="size-5 text-primary" />
        </div>
        <p class="text-base font-semibold text-highlighted">{{ t('community.widgetSharePage.signInTitle') }}</p>
        <p class="max-w-sm text-sm text-muted">{{ t('community.widgetSharePage.signInBody') }}</p>
        <UButton icon="i-lucide-log-in" color="primary" size="sm" @click="openAuth('email')">
          {{ t('community.widgetSharePage.signIn') }}
        </UButton>
      </div>

      <div v-else-if="loading && !share" data-state="loading" class="flex flex-col items-center gap-3 py-16 text-center">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UiLoadingSkeleton />
        </div>
        <p class="text-sm font-medium text-muted">{{ t('community.widgetSharePage.loading') }}</p>
      </div>

      <div v-else-if="problem" data-state="error" class="flex flex-col items-center gap-3 py-16 text-center">
        <UIcon
          :name="problem === 'network' ? 'i-lucide-wifi-off' : 'i-lucide-triangle-alert'"
          class="size-8 text-dimmed"
        />
        <p class="max-w-sm text-sm text-muted">{{ problemText }}</p>
        <UButton
          v-if="problem !== 'unavailable'"
          icon="i-lucide-rotate-cw"
          color="neutral"
          variant="soft"
          size="sm"
          @click="refresh"
        >
          {{ t('community.widgetSharePage.retry') }}
        </UButton>
        <UButton v-else to="/" color="primary" variant="soft" size="sm">
          {{ t('community.widgetSharePage.openApp') }}
        </UButton>
      </div>

      <div v-else-if="missing || !share" data-state="not-found" class="flex flex-col items-center gap-3 py-16 text-center">
        <UIcon name="i-lucide-package-x" class="size-8 text-dimmed" />
        <p class="text-base font-semibold text-highlighted">
          {{ declined ? t('community.widgetInvite.declinedTitle') : t('community.widgetSharePage.notFoundTitle') }}
        </p>
        <p class="max-w-sm text-sm text-muted">
          {{ declined ? t('community.widgetInvite.declinedBody') : t('community.widgetSharePage.notFound') }}
        </p>
        <UButton to="/" color="primary" variant="soft" size="sm">
          {{ t('community.widgetSharePage.openApp') }}
        </UButton>
      </div>

      <article v-else data-state="ready" class="overflow-hidden rounded-2xl border border-default">
        <div class="flex flex-col gap-4 p-4 sm:p-6">
          <div class="flex items-center gap-3">
            <UAvatar
              :src="share.sender?.avatar_url ?? undefined"
              :alt="senderName"
              size="md"
            />
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm text-default">{{ byline }}</p>
              <p v-if="sentOn" class="text-xs text-dimmed">{{ sentOn }}</p>
            </div>
            <span class="flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5 text-xs text-muted">
              <UIcon name="i-lucide-lock" class="size-3" />
              {{ t('community.widgetSharePage.private') }}
            </span>
          </div>

          <div class="flex items-start gap-3">
            <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
              <UIcon name="i-lucide-box" class="size-5 text-primary" />
            </div>
            <h2 class="min-w-0 break-words pt-1.5 text-lg font-semibold text-highlighted">{{ share.title }}</h2>
          </div>

          <p v-if="mine" class="text-sm text-muted">
            {{ t('community.widgetSharePage.sentTo', { name: recipientName }) }} ·
            {{ accepted
              ? t('community.widgetSharePage.recipientAdded', { name: recipientName })
              : t('community.widgetSharePage.recipientPending', { name: recipientName }) }}
          </p>

          <section class="flex flex-col gap-2" data-section="run">
            <UButton
              block
              :size="mine ? 'lg' : 'md'"
              :color="mine ? 'primary' : 'neutral'"
              :variant="mine ? 'solid' : 'soft'"
              :icon="running ? 'i-lucide-x' : 'i-lucide-play'"
              :loading="launching"
              :disabled="launching"
              @click="onRun"
            >
              {{ running ? t('community.widgetSharePage.stopRun') : t('community.widgetSharePage.run') }}
            </UButton>
            <div
              v-if="running"
              data-run="snapshot"
              class="h-[420px] w-full overflow-hidden rounded-xl border border-default"
            >
              <WidgetsRuntime
                :code="share.code"
                :files="snapshotFiles"
                :widget-id="`share:${share.id}`"
                :title="share.title"
                stats="off"
              />
            </div>
            <p v-if="running && mine" class="text-xs text-dimmed">
              {{ t('community.widgetSharePage.runningSnapshot') }}
            </p>
          </section>

          <section>
            <div class="mb-1.5 flex items-center justify-between gap-2">
              <p class="text-[10.5px] font-semibold uppercase tracking-wider text-dimmed">
                {{ t('community.widgetSharePage.code') }}
                <span class="ml-1 font-normal normal-case tracking-normal">{{ codeSummary }}</span>
              </p>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                :icon="codeOpen ? 'i-lucide-chevron-up' : 'i-lucide-code'"
                @click="codeOpen = !codeOpen"
              >
                {{ codeOpen ? t('community.widgetSharePage.hideCode') : t('community.widgetSharePage.showCode') }}
              </UButton>
            </div>
            <pre
              v-if="codeOpen"
              class="max-h-[28rem] overflow-auto rounded-xl border border-default bg-elevated/60 p-3 font-mono text-xs leading-relaxed text-default"
            ><code>{{ share.code }}</code></pre>
          </section>

          <template v-if="!mine">
            <p class="flex items-start gap-2 text-xs leading-relaxed text-muted">
              <UIcon name="i-lucide-shield-check" class="mt-0.5 size-3.5 shrink-0" />
              <span>{{ t('community.widgetSharePage.runsWith') }}</span>
            </p>
            <div class="flex flex-col gap-1.5">
              <UButton
                block
                size="lg"
                color="primary"
                :icon="accepted ? 'i-lucide-play' : 'i-lucide-plus'"
                :loading="adding"
                :disabled="adding || declining"
                @click="onAdd"
              >
                {{ accepted ? t('community.widgetSharePage.open') : t('community.widgetSharePage.add') }}
              </UButton>
              <p v-if="accepted" class="text-center text-xs text-dimmed">
                {{ t('community.widgetSharePage.alreadyAdded') }}
              </p>
              <UButton
                v-else
                block
                color="neutral"
                variant="ghost"
                size="sm"
                :loading="declining"
                :disabled="declining || adding"
                data-action="decline"
                @click="onDecline"
              >
                {{ t('community.widgetInvite.decline') }}
              </UButton>
            </div>
          </template>
        </div>
      </article>
    </div>

    <AccountAuthModal />
  </main>
</template>

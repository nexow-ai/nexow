<script setup lang="ts">
// The You tab's Requests surface: who has asked to connect with you, and who
// you're still waiting on.
//
// An incoming card shows the whole ask — the note, and the email they chose to
// share — because that IS the decision. Accepting runs one RPC that makes both
// sides follow each other, so the card is immediately replaced by a "you're
// connected" row with a Message button: the point of accepting is the
// conversation, and making the user go hunt for it afterwards would waste the
// one moment they're certain to want it.
//
// Declining is quiet by design: the requester is never told. They only see
// their pending ask disappear.
import { notify } from '~/utils/notify'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import type { ConnectionRequest } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const requests = useConnectionRequests()
const contacts = useCommunityContacts()
const { openCommunityProfile } = useCommunity()
const { openMessagesWith } = useMessagesPopup()

// The tab row already loads this store for its chip; ensureLoaded covers a
// directly-opened tab without re-fetching what's already here.
onMounted(() => { void requests.ensureLoaded() })

/** People accepted in THIS session — the card that replaces the ask, with the
 *  Message button pointed at the brand-new conversation. */
const justAccepted = ref<ConnectionRequest[]>([])

function personName(request: ConnectionRequest): string {
  return request.person?.display_name || request.person?.username || t('community.post.unnamed')
}

async function accept(request: ConnectionRequest) {
  const { error } = await requests.respond(request, true)
  if (error === 'notSignedIn') return
  if (error) {
    notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
    return
  }
  justAccepted.value = [request, ...justAccepted.value]
  // Both follows just landed, so the viewer's relation lists (and the DM
  // permission they encode) are stale until they're re-read.
  void contacts.loadAll()
}

async function decline(request: ConnectionRequest) {
  const { error } = await requests.respond(request, false)
  if (error === 'notSignedIn') return
  if (error) notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
}

async function withdraw(request: ConnectionRequest) {
  const { error } = await requests.cancel(request)
  if (error === 'notSignedIn') return
  if (error) notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
}

function message(request: ConnectionRequest) {
  const person = request.person
  if (!person) return
  openMessagesWith({
    id: person.id,
    username: person.username,
    display_name: person.display_name,
    avatar_url: person.avatar_url
  })
}

const empty = computed(() =>
  !requests.incoming.value.length
  && !requests.outgoing.value.length
  && !justAccepted.value.length
)
</script>

<template>
  <div class="overflow-y-auto">
    <div v-if="requests.loading.value && empty" class="flex justify-center py-8">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
    </div>

    <div v-else-if="empty" class="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <UIcon name="i-lucide-user-round-plus" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('community.connect.requests.empty') }}</p>
      <p class="max-w-xs text-xs text-dimmed">{{ t('community.connect.requests.emptyHint') }}</p>
    </div>

    <template v-else>
      <!-- Accepted just now: the handshake's payoff, one click from the chat. -->
      <section v-if="justAccepted.length">
        <ul class="flex flex-col">
          <li
            v-for="request in justAccepted"
            :key="`accepted-${request.id}`"
            class="flex items-center gap-2 border-b border-default bg-success/5 px-3 py-2.5"
          >
            <UAvatar :src="request.person?.avatar_url ?? undefined" :alt="personName(request)" size="sm" />
            <p class="min-w-0 flex-1 text-xs leading-5 text-default">
              <span class="font-medium text-highlighted">{{ personName(request) }}</span>
              {{ ' ' + t('community.connect.requests.nowConnected') }}
            </p>
            <UButton
              icon="i-lucide-mail"
              :label="t('account.profile.hero.message')"
              color="primary"
              variant="soft"
              size="3xs"
              @click="message(request)"
            />
          </li>
        </ul>
      </section>

      <!-- Incoming: the asks awaiting an answer. -->
      <section v-if="requests.incoming.value.length">
        <h3 class="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('community.connect.requests.incomingTitle') }}
        </h3>
        <ul class="flex flex-col">
          <li
            v-for="request in requests.incoming.value"
            :key="request.id"
            class="border-b border-default px-3 py-2.5"
          >
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                :aria-label="personName(request)"
                @click="openCommunityProfile(request.person?.username)"
              >
                <UAvatar :src="request.person?.avatar_url ?? undefined" :alt="personName(request)" size="sm" />
              </button>
              <p class="min-w-0 flex-1 text-xs leading-5 text-default">
                <button
                  type="button"
                  class="font-medium text-highlighted hover:underline focus:outline-none"
                  @click="openCommunityProfile(request.person?.username)"
                >{{ personName(request) }}</button>
                {{ ' ' + t('community.connect.requests.wantsToConnect') }}
              </p>
              <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(request.created_at) }}</span>
            </div>

            <div
              v-if="request.note"
              class="ml-9 mt-1.5 rounded-md border-l-2 border-accented bg-elevated/50 px-2 py-1.5 text-xs text-muted"
            >
              <p class="whitespace-pre-wrap break-words">{{ request.note }}</p>
            </div>

            <div v-if="request.contact_email" class="ml-9 mt-1.5 flex items-center gap-1.5 text-xs text-muted">
              <UIcon name="i-lucide-mail" class="size-3.5 shrink-0 text-dimmed" />
              <a
                :href="`mailto:${request.contact_email}`"
                class="truncate text-primary hover:underline"
              >{{ request.contact_email }}</a>
            </div>

            <div class="ml-9 mt-2 flex items-center gap-1.5">
              <UButton
                icon="i-lucide-check"
                :label="t('community.connect.requests.accept')"
                color="primary"
                variant="solid"
                size="3xs"
                :loading="requests.isBusy(request.id)"
                @click="accept(request)"
              />
              <UButton
                icon="i-lucide-x"
                :label="t('community.connect.requests.decline')"
                color="neutral"
                variant="ghost"
                size="3xs"
                :disabled="requests.isBusy(request.id)"
                @click="decline(request)"
              />
            </div>
          </li>
        </ul>
      </section>

      <!-- Outgoing: still waiting, withdrawable. -->
      <section v-if="requests.outgoing.value.length">
        <h3 class="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('community.connect.requests.outgoingTitle') }}
        </h3>
        <ul class="flex flex-col">
          <li
            v-for="request in requests.outgoing.value"
            :key="request.id"
            class="flex items-center gap-2 border-b border-default px-3 py-2.5"
          >
            <button
              type="button"
              class="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              :aria-label="personName(request)"
              @click="openCommunityProfile(request.person?.username)"
            >
              <UAvatar :src="request.person?.avatar_url ?? undefined" :alt="personName(request)" size="sm" />
            </button>
            <p class="min-w-0 flex-1 text-xs leading-5 text-default">
              <button
                type="button"
                class="font-medium text-highlighted hover:underline focus:outline-none"
                @click="openCommunityProfile(request.person?.username)"
              >{{ personName(request) }}</button>
              {{ ' ' + t('community.connect.requests.awaitingReply') }}
            </p>
            <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(request.created_at) }}</span>
            <UButton
              :label="t('community.connect.requests.withdraw')"
              color="neutral"
              variant="ghost"
              size="3xs"
              :loading="requests.isBusy(request.id)"
              @click="withdraw(request)"
            />
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { notify } from '~/utils/notify'
import { checkUsernameFormat, normalizeUsername, type UsernameStatus } from '~/composables/account/useUsername'
import { countryFlagEmoji, countryName, countrySelectOptions } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import type { ProfileFeedPost, PublicProfile } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  username?: string
  editable?: boolean
  panel?: boolean
  initialProfile?: PublicProfile | null
  initialPosts?: ProfileFeedPost[]
}>(), {
  editable: false,
  panel: false,
  initialProfile: null,
  initialPosts: () => []
})

const { t } = useI18n()
const auth = useAuth()
const feed = useProfileFeed()

const avatarInput = useTemplateRef<HTMLInputElement>('avatarInput')
const bannerInput = useTemplateRef<HTMLInputElement>('bannerInput')
const mediaInput = useTemplateRef<HTMLInputElement>('mediaInput')

const editingProfile = ref(false)
const savingProfile = ref(false)
const uploadingAvatar = ref(false)
const uploadingBanner = ref(false)
const postBody = ref('')
const selectedFiles = ref<File[]>([])
const name = ref('')
const description = ref('')
const username = ref('')
const countryCode = ref<string | null>(null)
const accentColor = ref<string | null>(null)
const usernameStatus = ref<UsernameStatus>({ state: 'idle' })

const countryItems = computed(() => countrySelectOptions(t('account.profile.countryWorld')))
const profileCountryEmoji = computed(() => countryFlagEmoji(profile.value?.country_code))
const profileAccentStyle = computed(() => profileAccentRingStyle(profile.value?.accent_color))

const profile = computed(() => feed.profile.value)
const displayName = computed(() => profile.value?.display_name || profile.value?.username || t('account.profile.unnamed'))
const publicPath = computed(() => profile.value?.username ? `/${profile.value.username}` : '')
const publicUrl = computed(() => {
  if (!publicPath.value) return ''
  return import.meta.client ? `${window.location.origin}${publicPath.value}` : publicPath.value
})
const canPost = computed(() => props.editable && (!!postBody.value.trim() || selectedFiles.value.length > 0))

const pinnedPosts = computed(() => feed.posts.value.filter((post) => post.pinned_at))
const regularPosts = computed(() => feed.posts.value.filter((post) => !post.pinned_at))

watch(
  () => [props.username, auth.profile.value, props.editable, props.initialProfile] as const,
  async ([routeUsername, authProfile, editable]) => {
    if (editable) {
      if (!authProfile && auth.isAuthenticated.value) await auth.loadProfile()
      if (auth.profile.value) await feed.loadProfile(auth.profile.value)
      return
    }
    if (props.initialProfile) {
      feed.setInitialProfile(props.initialProfile, props.initialPosts)
      return
    }
    if (routeUsername) await feed.loadByUsername(routeUsername)
  },
  { immediate: true }
)

onMounted(() => {
  if (!props.editable && props.initialProfile) feed.startRealtime(props.initialProfile.id)
})

watch(profile, (p) => {
  name.value = p?.display_name ?? ''
  description.value = p?.description ?? ''
  username.value = p?.username ?? ''
  countryCode.value = p?.country_code ?? null
  accentColor.value = p?.accent_color ?? null
}, { immediate: true })

function startEditing() {
  editingProfile.value = true
}

async function saveProfile() {
  const current = normalizeUsername(auth.profile.value?.username ?? '')
  const nextUsername = normalizeUsername(username.value)
  if (nextUsername && nextUsername !== current) {
    const fmt = checkUsernameFormat(nextUsername)
    if (fmt !== 'ok') {
      notify({ level: 'error', title: t(`account.auth.username.invalid.${fmt === 'empty' ? 'short' : fmt}`) })
      return
    }
    if (usernameStatus.value.state === 'taken') {
      notify({ level: 'error', title: t('account.auth.username.taken') })
      return
    }
    if (usernameStatus.value.state !== 'available') {
      notify({ level: 'error', title: t('account.auth.username.checkFirst') })
      return
    }
  }

  savingProfile.value = true
  const { error } = await auth.updateProfile({
    display_name: name.value.trim() || null,
    description: description.value.trim() || null,
    username: nextUsername || null,
    country_code: countryCode.value ? countryCode.value.toUpperCase() : null,
    accent_color: accentColor.value
  })
  savingProfile.value = false
  if (error) {
    notify({ level: 'error', title: error })
    return
  }
  if (auth.profile.value) await feed.loadProfile(auth.profile.value)
  editingProfile.value = false
  notify({ level: 'success', title: t('account.profile.saved') })
}

async function pickProfileImage(e: Event, bucket: 'avatars' | 'banners') {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const flag = bucket === 'avatars' ? uploadingAvatar : uploadingBanner
  flag.value = true
  const { error } = await auth.uploadImage(file, bucket)
  flag.value = false
  if (error) {
    notify({ level: 'error', title: t('account.profile.uploadFailed'), description: error })
    return
  }
  if (auth.profile.value) await feed.loadProfile(auth.profile.value)
}

function onMediaPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  selectedFiles.value = [...selectedFiles.value, ...files].slice(0, 8)
}

function removeSelected(index: number) {
  selectedFiles.value = selectedFiles.value.filter((_, i) => i !== index)
}

async function publishPost() {
  if (!canPost.value) return
  const { error } = await feed.createPost(postBody.value, selectedFiles.value)
  if (error) {
    notify({ level: 'error', title: t('account.profile.feed.postFailed'), description: error })
    return
  }
  postBody.value = ''
  selectedFiles.value = []
}

async function deletePost(post: ProfileFeedPost) {
  const { error } = await feed.deletePost(post)
  if (error) notify({ level: 'error', title: t('account.profile.feed.deleteFailed'), description: error })
}

async function setPinned(post: ProfileFeedPost, pinned: boolean) {
  const { error } = await feed.setPinned(post, pinned)
  if (error) notify({ level: 'error', title: t('account.profile.feed.pinFailed'), description: error })
}

async function copyProfileLink() {
  if (!publicUrl.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(publicUrl.value)
  notify({ level: 'success', title: t('account.profile.publicLinkCopied') })
}
</script>

<template>
  <div class="flex flex-col gap-3" :class="panel ? '' : 'mx-auto w-full max-w-3xl'">
    <div v-if="feed.loading.value" class="flex flex-col gap-3">
      <USkeleton class="h-40 w-full rounded-xl" />
      <USkeleton class="h-24 w-full rounded-xl" />
      <USkeleton class="h-28 w-full rounded-xl" />
    </div>

    <div v-else-if="!profile" class="rounded-xl border border-default bg-elevated/35 p-6 text-center">
      <UIcon name="i-lucide-user-x" class="mx-auto mb-2 size-8 text-dimmed" />
      <p class="text-sm font-medium text-highlighted">{{ $t('account.profile.notFound') }}</p>
      <p class="mt-1 text-xs text-dimmed">{{ $t('account.profile.notFoundHint') }}</p>
    </div>

    <template v-else>
      <section class="overflow-hidden rounded-xl border border-default bg-elevated/30">
        <div
          class="relative h-36 bg-elevated bg-cover bg-center sm:h-44"
          :style="profile.banner_url ? { backgroundImage: `url(${profile.banner_url})` } : undefined"
        >
          <div class="absolute inset-0 bg-gradient-to-t from-default/80 via-default/10 to-transparent" />
          <UButton
            v-if="editable"
            icon="i-lucide-image"
            color="neutral"
            variant="solid"
            size="xs"
            square
            class="absolute right-2 top-2 opacity-90"
            :loading="uploadingBanner"
            :aria-label="$t('account.profile.banner')"
            @click="bannerInput?.click()"
          />
        </div>

        <div class="relative px-3 pb-4 sm:px-4">
          <div class="-mt-10 flex items-end justify-between gap-3">
            <div class="relative">
              <UAvatar
                :src="profile.avatar_url ?? undefined"
                :alt="displayName"
                size="3xl"
                class="rounded-full ring-4 ring-default"
                :style="profileAccentStyle"
              />
              <UButton
                v-if="editable"
                icon="i-lucide-camera"
                color="neutral"
                variant="solid"
                size="3xs"
                square
                class="absolute bottom-0 right-0"
                :loading="uploadingAvatar"
                :aria-label="$t('account.profile.change')"
                @click="avatarInput?.click()"
              />
            </div>

            <div class="mb-1 flex items-center gap-1">
              <UBadge v-if="feed.live.value" color="success" variant="subtle" size="sm">
                {{ $t('account.profile.feed.live') }}
              </UBadge>
              <UButton
                v-if="publicPath"
                icon="i-lucide-copy"
                color="neutral"
                variant="subtle"
                size="xs"
                square
                :aria-label="$t('account.profile.copyPublicLink')"
                @click="copyProfileLink"
              />
              <UButton
                v-if="editable && publicPath"
                icon="i-lucide-external-link"
                color="neutral"
                variant="subtle"
                size="xs"
                square
                :to="publicPath"
                target="_blank"
                :aria-label="$t('account.profile.viewPublic')"
              />
            </div>
          </div>

          <input ref="avatarInput" type="file" accept="image/*" class="hidden" @change="pickProfileImage($event, 'avatars')">
          <input ref="bannerInput" type="file" accept="image/*" class="hidden" @change="pickProfileImage($event, 'banners')">

          <div class="mt-3">
            <template v-if="editable && editingProfile">
              <div class="flex flex-col gap-2">
                <UFormField :label="$t('account.auth.username.label')" :hint="$t('account.profile.usernameHint')">
                  <AccountUsernameField
                    v-model="username"
                    size="sm"
                    hide-idle-message
                    :ignore="() => auth.profile.value?.username"
                    @update:status="usernameStatus = $event"
                  />
                </UFormField>
                <UFormField :label="$t('account.profile.displayName')">
                  <UInput v-model="name" :placeholder="$t('account.profile.displayNamePlaceholder')" size="sm" class="w-full" />
                </UFormField>
                <UFormField :label="$t('account.profile.description')">
                  <UTextarea
                    v-model="description"
                    :rows="3"
                    autoresize
                    :placeholder="$t('account.profile.descriptionPlaceholder')"
                    size="sm"
                    class="w-full"
                  />
                </UFormField>
                <UFormField :label="$t('account.profile.country')" :hint="$t('account.profile.countryHint')">
                  <USelect
                    v-model="countryCode"
                    :items="countryItems"
                    value-key="value"
                    label-key="label"
                    size="sm"
                    class="w-full"
                  />
                </UFormField>
                <UFormField :label="$t('account.profile.accent')" :hint="$t('account.profile.accentHint')">
                  <AccountProfileAccentPicker v-model="accentColor" />
                </UFormField>
                <div class="flex justify-end gap-2">
                  <UButton
                    :label="$t('account.profile.cancel')"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :disabled="savingProfile"
                    @click="editingProfile = false"
                  />
                  <UButton
                    :label="$t('account.profile.save')"
                    icon="i-lucide-check"
                    color="primary"
                    size="xs"
                    :loading="savingProfile"
                    @click="saveProfile"
                  />
                </div>
              </div>
            </template>

            <template v-else>
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <h1 class="truncate text-lg font-semibold text-highlighted">{{ displayName }}</h1>
                    <span class="shrink-0 text-base leading-none" :title="countryName(profile.country_code) ?? $t('account.profile.countryWorld')">
                      {{ profileCountryEmoji }}
                    </span>
                    <span
                      v-if="profile.accent_color"
                      class="size-2.5 shrink-0 rounded-full"
                      :style="{ backgroundColor: profile.accent_color }"
                      :title="$t('account.profile.accent')"
                    />
                  </div>
                  <p v-if="profile.username" class="text-sm text-primary">@{{ profile.username }}</p>
                  <p v-if="profile.description" class="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted">
                    {{ profile.description }}
                  </p>
                  <p v-else class="mt-2 text-sm text-dimmed">{{ $t('account.profile.emptyBio') }}</p>
                </div>
                <UButton
                  v-if="editable"
                  icon="i-lucide-pencil"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                  square
                  :aria-label="$t('account.profile.edit')"
                  @click="startEditing"
                />
              </div>
            </template>
          </div>
        </div>
      </section>

      <section v-if="editable" class="rounded-xl border border-default bg-elevated/30 p-3">
        <UTextarea
          v-model="postBody"
          :rows="3"
          autoresize
          :placeholder="$t('account.profile.feed.placeholder')"
          variant="none"
          class="w-full"
        />
        <div v-if="selectedFiles.length" class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="(file, index) in selectedFiles"
            :key="`${file.name}-${index}`"
            type="button"
            class="flex max-w-full items-center gap-1 rounded-full border border-default bg-default px-2 py-1 text-[11px] text-muted"
            @click="removeSelected(index)"
          >
            <UIcon :name="file.type.startsWith('video/') ? 'i-lucide-video' : 'i-lucide-image'" class="size-3" />
            <span class="truncate">{{ file.name }}</span>
            <UIcon name="i-lucide-x" class="size-3" />
          </button>
        </div>
        <div class="mt-2 flex items-center justify-between gap-2 border-t border-default pt-2">
          <input ref="mediaInput" type="file" accept="image/*,video/*" multiple class="hidden" @change="onMediaPicked">
          <UButton
            icon="i-lucide-paperclip"
            :label="$t('account.profile.feed.addMedia')"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="mediaInput?.click()"
          />
          <UButton
            icon="i-lucide-send"
            :label="$t('account.profile.feed.post')"
            color="primary"
            size="xs"
            :disabled="!canPost"
            :loading="feed.posting.value"
            @click="publishPost"
          />
        </div>
      </section>

      <section v-if="pinnedPosts.length" class="flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <UIcon name="i-lucide-pin" class="size-3.5 text-primary" />
          <h2 class="text-sm font-semibold text-highlighted">{{ $t('account.profile.feed.pinnedTitle') }}</h2>
        </div>
        <AccountProfilePostCard
          v-for="post in pinnedPosts"
          :key="post.id"
          :post="post"
          :author-name="displayName"
          :author-username="profile.username"
          :author-avatar="profile.avatar_url"
          :author-country-code="profile.country_code"
          :author-accent-color="profile.accent_color"
          :editable="editable"
          @pin="setPinned(post, $event)"
          @delete="deletePost(post)"
        />
      </section>

      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-highlighted">{{ $t('account.profile.feed.title') }}</h2>
          <span class="text-[11px] text-dimmed">{{ $t('account.profile.feed.count', feed.posts.value.length) }}</span>
        </div>

        <p v-if="!feed.posts.value.length" class="rounded-xl border border-dashed border-default p-5 text-center text-sm text-dimmed">
          {{ editable ? $t('account.profile.feed.emptyOwner') : $t('account.profile.feed.emptyPublic') }}
        </p>

        <AccountProfilePostCard
          v-for="post in regularPosts"
          :key="post.id"
          :post="post"
          :author-name="displayName"
          :author-username="profile.username"
          :author-avatar="profile.avatar_url"
          :author-country-code="profile.country_code"
          :author-accent-color="profile.accent_color"
          :editable="editable"
          @pin="setPinned(post, $event)"
          @delete="deletePost(post)"
        />
      </section>
    </template>
  </div>
</template>

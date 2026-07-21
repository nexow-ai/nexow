<script setup lang="ts">
import { notify } from '~/utils/notify'
import { checkUsernameFormat, normalizeUsername, type UsernameStatus } from '~/composables/account/useUsername'
import { countryFlagEmoji, countryName, countrySelectOptions } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import { publicProfilePath, publicProfileUrl } from '~/utils/profile/publicUrl'
import { hasProfileThemeSnapshot, type ProfileThemeSelection } from '~/utils/profile/theme'
import { useAppearance, canonicalLook, type AppearancePrefs } from '~/composables/settings/useAppearance'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import type { Json } from '~/types/database.types'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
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

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const feed = useProfileFeed()

const postIds = computed(() =>
  props.editable ? [] : feed.posts.value.map((post) => post.id)
)
const postInteractions = useProfilePostInteractions(postIds)
provide(PROFILE_POST_INTERACTIONS_KEY, postInteractions)

const avatarInput = useTemplateRef<HTMLInputElement>('avatarInput')
const bannerInput = useTemplateRef<HTMLInputElement>('bannerInput')
const mediaInput = useTemplateRef<HTMLInputElement>('mediaInput')

const editingProfile = ref(false)
const savingProfile = ref(false)
const pendingAvatarFile = ref<File | null>(null)
const pendingBannerFile = ref<File | null>(null)
const pendingAvatarPreview = ref<string | null>(null)
const pendingBannerPreview = ref<string | null>(null)
const postBody = ref('')
// Plain ref, not useTemplateRef: the latter throws under mountSuspended in tests.
const composer = ref<{ vanishAndSubmit: () => void } | null>(null)

const feedPlaceholders = computed(() => [
  'Share your market insights...',
  'What trading strategies are you using?',
  'Discuss portfolio performance...',
  'Ask the community for advice...'
])
const selectedFiles = ref<File[]>([])
const name = ref('')
const description = ref('')
const username = ref('')
const countryCode = ref<string | null>(null)
const accentColor = ref<string | null>(null)
const showCountryOnPosts = ref(true)
const showAccentOnPosts = ref(true)
const profileThemePreset = ref<string | null>(null)
// Full theme snapshot (canonical) — preferred over the preset id everywhere.
const profileTheme = ref<AppearancePrefs | null>(null)
const usernameStatus = ref<UsernameStatus>({ state: 'idle' })

// Bridges the two theme refs to the picker's selection object.
const themeSelection = computed<ProfileThemeSelection>({
  get: () => ({ preset: profileThemePreset.value, snapshot: profileTheme.value }),
  set: (v) => {
    profileThemePreset.value = v.preset
    profileTheme.value = v.snapshot
  }
})

function profileThemeFromRow(p: PublicProfile | null | undefined): AppearancePrefs | null {
  return hasProfileThemeSnapshot(p?.profile_theme) ? (p!.profile_theme as unknown as AppearancePrefs) : null
}

interface ProfileFormSnapshot {
  displayName: string
  description: string
  username: string
  countryCode: string | null
  accentColor: string | null
  showCountryOnPosts: boolean
  showAccentOnPosts: boolean
  profileThemePreset: string | null
  profileTheme: string | null
  pendingAvatar: boolean
  pendingBanner: boolean
}

function snapshotFromProfile(p: PublicProfile | null | undefined): ProfileFormSnapshot {
  const theme = profileThemeFromRow(p)
  return {
    displayName: p?.display_name?.trim() ?? '',
    description: p?.description?.trim() ?? '',
    username: normalizeUsername(p?.username ?? ''),
    countryCode: p?.country_code ?? null,
    accentColor: p?.accent_color ?? null,
    showCountryOnPosts: p?.show_country_on_posts ?? true,
    showAccentOnPosts: p?.show_accent_on_posts ?? true,
    profileThemePreset: p?.profile_theme_preset ?? null,
    profileTheme: theme ? JSON.stringify(theme) : null,
    pendingAvatar: false,
    pendingBanner: false
  }
}

function snapshotFromForm(): ProfileFormSnapshot {
  return {
    displayName: name.value.trim(),
    description: description.value.trim(),
    username: normalizeUsername(username.value),
    countryCode: countryCode.value,
    accentColor: accentColor.value,
    showCountryOnPosts: showCountryOnPosts.value,
    showAccentOnPosts: showAccentOnPosts.value,
    profileThemePreset: profileThemePreset.value,
    profileTheme: profileTheme.value ? JSON.stringify(profileTheme.value) : null,
    pendingAvatar: !!pendingAvatarFile.value,
    pendingBanner: !!pendingBannerFile.value
  }
}

const editBaseline = ref<ProfileFormSnapshot | null>(null)

const profileDirty = computed(() => {
  if (!editingProfile.value || !editBaseline.value) return false
  return JSON.stringify(snapshotFromForm()) !== JSON.stringify(editBaseline.value)
})

if (props.editable) {
  useProfilePageTheme(
    () => ({ profile_theme: profileTheme.value, profile_theme_preset: profileThemePreset.value }),
    () => editingProfile.value
  )
}

// Viewing someone's profile inside a panel: theme the profile REGION only via
// scoped vars — a panel must never retheme the whole app (that's the public
// page's job, via useProfilePageTheme). Own editable profile keeps the viewer's
// theme; the full-page preview while editing runs through the global override.
const { activeKey } = useAppearance()
const rootThemeVars = computed(() =>
  props.editable ? undefined : scopedThemeVarsFromSnapshot(profile.value?.profile_theme, activeKey.value, { surface: 'profile' })
)

const countryItems = computed(() => countrySelectOptions(t('account.profile.countryWorld')))
const profileCountryEmoji = computed(() => countryFlagEmoji(profile.value?.country_code))
const profileAccentStyle = computed(() =>
  profileAccentRingStyle(editingProfile.value ? accentColor.value : profile.value?.accent_color)
)
const postCountryCode = computed(() =>
  profile.value?.show_country_on_posts ? profile.value.country_code : null
)
const postAccentColor = computed(() =>
  profile.value?.show_accent_on_posts ? profile.value.accent_color : null
)

const profile = computed(() => feed.profile.value)
const displayAvatarUrl = computed(() => pendingAvatarPreview.value ?? profile.value?.avatar_url ?? undefined)
const displayBannerUrl = computed(() => pendingBannerPreview.value ?? profile.value?.banner_url ?? undefined)
const displayName = computed(() => profile.value?.display_name || profile.value?.username || t('account.profile.unnamed'))
const publicPath = computed(() => profile.value?.username ? publicProfilePath(profile.value.username) : '')
const publicUrl = computed(() => profile.value?.username ? publicProfileUrl(profile.value.username) : '')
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
      // Same profile, live metadata update (theme/avatar/bio): patch in place so
      // realtime post updates aren't wiped by a re-seed.
      if (feed.profile.value?.id === props.initialProfile.id) {
        feed.patchProfile(props.initialProfile)
      } else {
        feed.setInitialProfile(props.initialProfile, props.initialPosts)
      }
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
  if (editingProfile.value) return
  name.value = p?.display_name ?? ''
  description.value = p?.description ?? ''
  username.value = p?.username ?? ''
  countryCode.value = p?.country_code ?? null
  accentColor.value = p?.accent_color ?? null
  showCountryOnPosts.value = p?.show_country_on_posts ?? true
  showAccentOnPosts.value = p?.show_accent_on_posts ?? true
  profileThemePreset.value = p?.profile_theme_preset ?? null
  profileTheme.value = profileThemeFromRow(p)
}, { immediate: true })

function clearPendingImages() {
  if (pendingAvatarPreview.value) URL.revokeObjectURL(pendingAvatarPreview.value)
  if (pendingBannerPreview.value) URL.revokeObjectURL(pendingBannerPreview.value)
  pendingAvatarFile.value = null
  pendingBannerFile.value = null
  pendingAvatarPreview.value = null
  pendingBannerPreview.value = null
}

function resetProfileForm() {
  const p = profile.value
  name.value = p?.display_name ?? ''
  description.value = p?.description ?? ''
  username.value = p?.username ?? ''
  countryCode.value = p?.country_code ?? null
  accentColor.value = p?.accent_color ?? null
  showCountryOnPosts.value = p?.show_country_on_posts ?? true
  showAccentOnPosts.value = p?.show_accent_on_posts ?? true
  profileThemePreset.value = p?.profile_theme_preset ?? null
  profileTheme.value = profileThemeFromRow(p)
  clearPendingImages()
}

function startEditing() {
  editingProfile.value = true
  editBaseline.value = snapshotFromForm()
}

function cancelEditing() {
  resetProfileForm()
  editingProfile.value = false
  editBaseline.value = null
}

function onSaveShortcut() {
  if (profileDirty.value && !savingProfile.value) void saveProfile()
}

onUnmounted(clearPendingImages)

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
  if (pendingAvatarFile.value) {
    const avatarResult = await auth.uploadImage(pendingAvatarFile.value, 'avatars')
    if (avatarResult.error) {
      savingProfile.value = false
      notify({ level: 'error', title: t('account.profile.uploadFailed'), description: avatarResult.error })
      return
    }
  }
  if (pendingBannerFile.value) {
    const bannerResult = await auth.uploadImage(pendingBannerFile.value, 'banners')
    if (bannerResult.error) {
      savingProfile.value = false
      notify({ level: 'error', title: t('account.profile.uploadFailed'), description: bannerResult.error })
      return
    }
  }
  const { error } = await auth.updateProfile({
    display_name: name.value.trim() || null,
    description: description.value.trim() || null,
    username: nextUsername || null,
    country_code: countryCode.value ? countryCode.value.toUpperCase() : null,
    accent_color: accentColor.value,
    show_country_on_posts: showCountryOnPosts.value,
    show_accent_on_posts: showAccentOnPosts.value,
    profile_theme_preset: profileThemePreset.value,
    profile_theme: profileTheme.value ? (canonicalLook(profileTheme.value) as unknown as Json) : null
  })
  savingProfile.value = false
  if (error) {
    notify({ level: 'error', title: error })
    return
  }
  if (auth.profile.value) await feed.loadProfile(auth.profile.value)
  clearPendingImages()
  editBaseline.value = null
  editingProfile.value = false
  notify({ level: 'success', title: t('account.profile.saved') })
}

function pickProfileImage(e: Event, bucket: 'avatars' | 'banners') {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  // Image buttons are reachable outside edit mode: enter it first so the
  // pending file flows through the usual dirty-check + save path.
  if (!editingProfile.value) startEditing()
  if (bucket === 'avatars') {
    if (pendingAvatarPreview.value) URL.revokeObjectURL(pendingAvatarPreview.value)
    pendingAvatarFile.value = file
    pendingAvatarPreview.value = URL.createObjectURL(file)
    return
  }
  if (pendingBannerPreview.value) URL.revokeObjectURL(pendingBannerPreview.value)
  pendingBannerFile.value = file
  pendingBannerPreview.value = URL.createObjectURL(file)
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

// Post button routes through the composer so the body dissolves on click, like
// Cmd/Ctrl+Enter does. A media-only post has no text to dissolve.
function onPost() {
  if (postBody.value.trim()) composer.value?.vanishAndSubmit()
  else void publishPost()
}

const pendingDeletePost = ref<ProfileFeedPost | null>(null)

async function confirmDeletePost() {
  if (!pendingDeletePost.value) return
  const { error } = await feed.deletePost(pendingDeletePost.value)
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
  <div class="flex flex-col gap-3" :class="panel ? '' : 'mx-auto w-full max-w-3xl'" :style="rootThemeVars">
    <div v-if="feed.loading.value" class="flex flex-col gap-3">
      <USkeleton class="h-40 w-full rounded-lg" />
      <USkeleton class="h-24 w-full rounded-lg" />
      <USkeleton class="h-28 w-full rounded-lg" />
    </div>

    <div v-else-if="!profile" class="rounded-lg border border-default bg-elevated/35 p-6 text-center">
      <UIcon name="i-lucide-user-x" class="mx-auto mb-2 size-8 text-dimmed" />
      <p class="text-sm font-medium text-highlighted">{{ $t('account.profile.notFound') }}</p>
      <p class="mt-1 text-xs text-dimmed">{{ $t('account.profile.notFoundHint') }}</p>
    </div>

    <template v-else>
      <section
        class="overflow-hidden rounded-lg border bg-elevated/30 transition-[border-color,box-shadow] duration-300"
        :class="profileDirty
          ? 'border-primary/45 shadow-[0_0_0_1px_color-mix(in_oklch,var(--ui-primary)_30%,transparent),0_0_28px_color-mix(in_oklch,var(--ui-primary)_16%,transparent)]'
          : 'border-default'"
      >
        <div
          class="relative h-36 bg-elevated bg-cover bg-center sm:h-44"
          :style="displayBannerUrl ? { backgroundImage: `url(${displayBannerUrl})` } : undefined"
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
            :aria-label="$t('account.profile.banner')"
            @click="bannerInput?.click()"
          />
        </div>

        <div class="relative px-3 pb-4 sm:px-4">
          <div class="-mt-10 flex items-end justify-between gap-3 sm:-mt-12">
            <div class="relative z-10">
              <UAvatar
                :src="displayAvatarUrl"
                :alt="displayName"
                size="3xl"
                class="size-20 rounded-full text-2xl ring-4 ring-default sm:size-24"
                :style="profileAccentStyle"
              />
              <UButton
                v-if="editable"
                icon="i-lucide-camera"
                color="neutral"
                variant="solid"
                size="xs"
                square
                class="absolute bottom-0.5 right-0.5"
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
              <div class="flex flex-col gap-2" @keydown.ctrl.enter.prevent="onSaveShortcut">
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
                <UFormField :label="$t('account.profile.country')">
                  <template #hint>
                    <USwitch
                      v-model="showCountryOnPosts"
                      size="xs"
                      :aria-label="$t('account.profile.countryOnPosts')"
                    />
                  </template>
                  <USelectMenu
                    v-model="countryCode"
                    :items="countryItems"
                    value-key="value"
                    label-key="label"
                    :filter-fields="['label', 'value']"
                    :search-input="{ placeholder: $t('account.profile.countrySearchPlaceholder'), icon: 'i-lucide-search' }"
                    virtualize
                    size="sm"
                    class="w-full"
                  />
                </UFormField>
                <UFormField :label="$t('account.profile.color')">
                  <template #hint>
                    <USwitch
                      v-model="showAccentOnPosts"
                      size="xs"
                      :aria-label="$t('account.profile.colorOnPosts')"
                    />
                  </template>
                  <AccountProfileAccentPicker v-model="accentColor" />
                </UFormField>
                <UFormField :label="$t('account.profile.theme')" :hint="$t('account.profile.themePreview')">
                  <AccountProfileThemePicker v-model="themeSelection" />
                </UFormField>
                <div class="flex min-h-8 items-center justify-end gap-2">
                  <UButton
                    :label="$t('account.profile.cancel')"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    :disabled="savingProfile"
                    @click="cancelEditing"
                  />
                  <Transition name="profile-save">
                    <UButton
                      v-if="profileDirty"
                      icon="i-lucide-check"
                      color="primary"
                      size="xs"
                      :loading="savingProfile"
                      @click="saveProfile"
                    >
                      <span class="flex items-center gap-1.5">
                        {{ $t('account.profile.save') }}
                        <span class="inline-flex items-center gap-0.5 opacity-75">
                          <UKbd value="ctrl" size="sm" />
                          <UKbd value="enter" size="sm" />
                        </span>
                      </span>
                    </UButton>
                  </Transition>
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
                      :title="$t('account.profile.color')"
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

      <section v-if="editable" class="rounded-lg border border-default bg-elevated/30 p-3">
        <CommonPlaceholdersAndVanishInput
          ref="composer"
          v-model="postBody"
          :placeholders="feedPlaceholders"
          multiline
          :rows="3"
          :disabled="feed.posting.value"
          @vanish="publishPost"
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
            @click="onPost"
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
          :author-country-code="postCountryCode"
          :author-accent-color="postAccentColor"
          :author-profile-theme="profile.profile_theme"
          :editable="editable"
          :interactive="!editable"
          @pin="setPinned(post, $event)"
          @delete="pendingDeletePost = post"
        />
      </section>

      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-highlighted">{{ $t('account.profile.feed.title') }}</h2>
          <span class="text-[11px] text-dimmed">{{ $t('account.profile.feed.count', feed.posts.value.length) }}</span>
        </div>

        <p v-if="!feed.posts.value.length" class="rounded-lg border border-dashed border-default p-5 text-center text-sm text-dimmed">
          {{ editable ? $t('account.profile.feed.emptyOwner') : $t('account.profile.feed.emptyPublic') }}
        </p>

        <AccountProfilePostCard
          v-for="post in regularPosts"
          :key="post.id"
          :post="post"
          :author-name="displayName"
          :author-username="profile.username"
          :author-avatar="profile.avatar_url"
          :author-country-code="postCountryCode"
          :author-accent-color="postAccentColor"
          :author-profile-theme="profile.profile_theme"
          :editable="editable"
          :interactive="!editable"
          @pin="setPinned(post, $event)"
          @delete="pendingDeletePost = post"
        />
      </section>
    </template>

    <UiConfirmModal
      :open="!!pendingDeletePost"
      :title="$t('account.profile.feed.deleteConfirmTitle')"
      :description="$t('account.profile.feed.deleteConfirmDesc')"
      :confirm-label="$t('account.profile.feed.delete')"
      @update:open="(v) => { if (!v) pendingDeletePost = null }"
      @confirm="confirmDeletePost"
    />
  </div>
</template>

<style scoped>
.profile-save-enter-active,
.profile-save-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.profile-save-enter-from,
.profile-save-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
</style>

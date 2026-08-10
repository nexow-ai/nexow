<script setup lang="ts">
// The owner's profile editor: banner, avatar, username, name, bio, country,
// accent, profile theme and which earned badges to pin on the public profile.
//
// It is a form, not a profile view — the profile itself is rendered by
// AccountProfileSurface everywhere it appears (the public page, Account →
// Profile, the panel peek). Profile expands this in place over the surface and
// collapses it again on save or cancel.
import { notify } from '~/utils/notify'
import { checkUsernameFormat, normalizeUsername, type UsernameStatus } from '~/composables/account/useUsername'
import { countrySelectOptions } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import { profileBannerPlaceholderStyle } from '~/utils/profile/bannerPlaceholder'
import { parseShowcaseBadges, type ShowcaseBadge } from '~/utils/profile/showcaseBadges'
import { hasProfileThemeSnapshot, type ProfileThemeSelection } from '~/utils/profile/theme'
import { canonicalLook, type AppearancePrefs } from '~/composables/settings/useAppearance'
import type { Json } from '~/types/database.types'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const avatarInput = useTemplateRef<HTMLInputElement>('avatarInput')
const bannerInput = useTemplateRef<HTMLInputElement>('bannerInput')

const saving = ref(false)
const pendingAvatarFile = ref<File | null>(null)
const pendingBannerFile = ref<File | null>(null)
const pendingAvatarPreview = ref<string | null>(null)
const pendingBannerPreview = ref<string | null>(null)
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
const showcaseBadges = ref<ShowcaseBadge[]>([])
const usernameStatus = ref<UsernameStatus>({ state: 'idle' })

const profile = computed(() => auth.profile.value)

// Bridges the two theme refs to the picker's selection object.
const themeSelection = computed<ProfileThemeSelection>({
  get: () => ({ preset: profileThemePreset.value, snapshot: profileTheme.value }),
  set: (v) => {
    profileThemePreset.value = v.preset
    profileTheme.value = v.snapshot
  }
})

// `profile_theme` stays `unknown` here on purpose: the auth row types it as the
// recursive Json, which blows TS's instantiation depth the moment it is narrowed.
function profileThemeFromRow(theme: unknown): AppearancePrefs | null {
  return hasProfileThemeSnapshot(theme) ? (theme as unknown as AppearancePrefs) : null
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
  showcaseBadges: string
  pendingAvatar: boolean
  pendingBanner: boolean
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
    showcaseBadges: JSON.stringify(showcaseBadges.value),
    pendingAvatar: !!pendingAvatarFile.value,
    pendingBanner: !!pendingBannerFile.value
  }
}

const baseline = ref<ProfileFormSnapshot | null>(null)
const dirty = computed(() => {
  if (!baseline.value) return false
  return JSON.stringify(snapshotFromForm()) !== JSON.stringify(baseline.value)
})

// Live theme preview while the form is open.
useProfilePageTheme(
  () => ({ profile_theme: profileTheme.value, profile_theme_preset: profileThemePreset.value })
)

const countryItems = computed(() => countrySelectOptions(t('account.profile.countryWorld')))
const accentStyle = computed(() => profileAccentRingStyle(accentColor.value))
const displayAvatarUrl = computed(() => pendingAvatarPreview.value ?? profile.value?.avatar_url ?? undefined)
const displayBannerUrl = computed(() => pendingBannerPreview.value ?? profile.value?.banner_url ?? undefined)
const bannerStyle = computed(() => {
  if (displayBannerUrl.value) return { backgroundImage: `url(${displayBannerUrl.value})` }
  return profileBannerPlaceholderStyle(profile.value?.id)
})
const displayName = computed(() => profile.value?.display_name || profile.value?.username || t('account.profile.unnamed'))

function fillFromProfile() {
  const p = profile.value
  name.value = p?.display_name ?? ''
  description.value = p?.description ?? ''
  username.value = p?.username ?? ''
  countryCode.value = p?.country_code ?? null
  accentColor.value = p?.accent_color ?? null
  showCountryOnPosts.value = p?.show_country_on_posts ?? true
  showAccentOnPosts.value = p?.show_accent_on_posts ?? true
  profileThemePreset.value = p?.profile_theme_preset ?? null
  profileTheme.value = profileThemeFromRow((p as { profile_theme?: unknown } | null)?.profile_theme)
  // Cast through unknown: Profile.showcase_badges is already unknown, but
  // optional chaining on the auth row still risks deep Json instantiation.
  showcaseBadges.value = parseShowcaseBadges((p as { showcase_badges?: unknown } | null)?.showcase_badges)
}

// Seed the form from the profile, and re-seed if it arrives late — but never
// under the user's fingers once they have started editing.
watch(profile, () => {
  if (baseline.value && dirty.value) return
  fillFromProfile()
  baseline.value = snapshotFromForm()
}, { immediate: true })

onMounted(async () => {
  if (!auth.profile.value && auth.isAuthenticated.value) await auth.loadProfile()
})

function clearPendingImages() {
  if (pendingAvatarPreview.value) URL.revokeObjectURL(pendingAvatarPreview.value)
  if (pendingBannerPreview.value) URL.revokeObjectURL(pendingBannerPreview.value)
  pendingAvatarFile.value = null
  pendingBannerFile.value = null
  pendingAvatarPreview.value = null
  pendingBannerPreview.value = null
}

onUnmounted(clearPendingImages)

function cancel() {
  fillFromProfile()
  clearPendingImages()
  baseline.value = null
  emit('close')
}

function onSaveShortcut() {
  if (dirty.value && !saving.value) void save()
}

async function save() {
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

  saving.value = true
  if (pendingAvatarFile.value) {
    const avatarResult = await auth.uploadImage(pendingAvatarFile.value, 'avatars')
    if (avatarResult.error) {
      saving.value = false
      notify({ level: 'error', title: t('account.profile.uploadFailed'), description: avatarResult.error })
      return
    }
  }
  if (pendingBannerFile.value) {
    const bannerResult = await auth.uploadImage(pendingBannerFile.value, 'banners')
    if (bannerResult.error) {
      saving.value = false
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
    profile_theme: profileTheme.value ? (canonicalLook(profileTheme.value) as unknown as Json) : null,
    showcase_badges: showcaseBadges.value as unknown as Json
  })
  saving.value = false
  if (error) {
    notify({ level: 'error', title: error })
    return
  }
  clearPendingImages()
  baseline.value = null
  notify({ level: 'success', title: t('account.profile.saved') })
  emit('close')
}

function pickProfileImage(e: Event, bucket: 'avatars' | 'banners') {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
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
</script>

<template>
  <section
    class="overflow-hidden rounded-lg border bg-elevated/30 transition-[border-color,box-shadow] duration-300"
    :class="dirty
      ? 'border-primary/45 shadow-[0_0_0_1px_color-mix(in_oklch,var(--ui-primary)_30%,transparent),0_0_28px_color-mix(in_oklch,var(--ui-primary)_16%,transparent)]'
      : 'border-default'"
  >
    <div
      class="relative h-56 bg-cover bg-center sm:h-72"
      :style="bannerStyle"
    >
      <div class="absolute inset-0 bg-gradient-to-t from-default/80 via-default/10 to-transparent" />
      <UButton
        icon="i-lucide-upload"
        color="neutral"
        variant="solid"
        size="xs"
        square
        class="absolute right-2 top-2 size-5 rounded-full !bg-white/40 text-black shadow-sm backdrop-blur-sm hover:!bg-white/55"
        :ui="{ base: 'p-0 gap-0 justify-center items-center', leadingIcon: 'size-2.5' }"
        :aria-label="t('account.profile.banner')"
        @click="bannerInput?.click()"
      />
    </div>

    <div class="relative px-3 pb-4 sm:px-4">
      <div class="-mt-12 flex items-end justify-between gap-3 sm:-mt-14">
        <div class="relative z-10">
          <UAvatar
            :src="displayAvatarUrl"
            :alt="displayName"
            size="3xl"
            class="size-24 rounded-full text-2xl ring-4 ring-default sm:size-28"
            :style="accentStyle"
          />
          <UButton
            icon="i-lucide-upload"
            color="neutral"
            variant="solid"
            size="xs"
            square
            class="absolute bottom-0.5 right-0.5 size-5 rounded-full !bg-white/40 text-black shadow-sm backdrop-blur-sm hover:!bg-white/55"
            :ui="{ base: 'p-0 gap-0 justify-center items-center', leadingIcon: 'size-2.5' }"
            :aria-label="t('account.profile.change')"
            @click="avatarInput?.click()"
          />
        </div>
      </div>

      <input ref="avatarInput" type="file" accept="image/*" class="hidden" @change="pickProfileImage($event, 'avatars')">
      <input ref="bannerInput" type="file" accept="image/*" class="hidden" @change="pickProfileImage($event, 'banners')">

      <div class="mt-3 flex flex-col gap-2" @keydown.ctrl.enter.prevent="onSaveShortcut">
        <UFormField :label="t('account.auth.username.label')" :hint="t('account.profile.usernameHint')">
          <AccountUsernameField
            v-model="username"
            size="sm"
            hide-idle-message
            :ignore="() => auth.profile.value?.username"
            @update:status="usernameStatus = $event"
          />
        </UFormField>
        <UFormField :label="t('account.profile.displayName')">
          <UInput v-model="name" :placeholder="t('account.profile.displayNamePlaceholder')" size="sm" class="w-full" />
        </UFormField>
        <UFormField :label="t('account.profile.description')">
          <UTextarea
            v-model="description"
            :rows="3"
            autoresize
            :placeholder="t('account.profile.descriptionPlaceholder')"
            size="sm"
            class="w-full"
          />
        </UFormField>
        <UFormField :label="t('account.profile.country')">
          <template #hint>
            <USwitch
              v-model="showCountryOnPosts"
              size="xs"
              :aria-label="t('account.profile.countryOnPosts')"
            />
          </template>
          <USelectMenu
            v-model="countryCode"
            :items="countryItems"
            value-key="value"
            label-key="label"
            :filter-fields="['label', 'value']"
            :search-input="{ placeholder: t('account.profile.countrySearchPlaceholder'), icon: 'i-lucide-search' }"
            virtualize
            size="sm"
            class="w-full"
          />
        </UFormField>
        <UFormField :label="t('account.profile.color')">
          <template #hint>
            <USwitch
              v-model="showAccentOnPosts"
              size="xs"
              :aria-label="t('account.profile.colorOnPosts')"
            />
          </template>
          <AccountProfileAccentPicker v-model="accentColor" />
        </UFormField>
        <UFormField :label="t('account.profile.theme')" :hint="t('account.profile.themePreview')">
          <AccountProfileThemePicker v-model="themeSelection" />
        </UFormField>
        <UFormField :label="t('account.profile.showcase.title')">
          <AccountShowcaseBadgePicker v-model="showcaseBadges" />
        </UFormField>
        <div class="flex min-h-8 items-center justify-end gap-2">
          <UButton
            :label="t('account.profile.cancel')"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="saving"
            @click="cancel"
          />
          <Transition name="profile-save">
            <UButton
              v-if="dirty"
              icon="i-lucide-check"
              color="primary"
              size="xs"
              :loading="saving"
              @click="save"
            >
              <span class="flex items-center gap-1.5">
                {{ t('account.profile.save') }}
                <span class="inline-flex items-center gap-0.5 opacity-75">
                  <UKbd value="ctrl" size="sm" />
                  <UKbd value="enter" size="sm" />
                </span>
              </span>
            </UButton>
          </Transition>
        </div>
      </div>
    </div>
  </section>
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

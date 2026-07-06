<script setup lang="ts">
// Account → Profile. Signed out: a prompt to sign in. Signed in: the profile
// editor — banner + avatar (uploaded to Storage), community @handle, display
// name, description.
import { notify } from '~/utils/notify'
import { useUsernameAvailability, useUsernameFeedback, checkUsernameFormat, normalizeUsername } from '~/composables/account/useUsername'

const { t } = useI18n()
const auth = useAuth()

const name = ref('')
const description = ref('')
const username = ref('')
const saving = ref(false)
const uploadingAvatar = ref(false)
const uploadingBanner = ref(false)
const avatarInput = useTemplateRef<HTMLInputElement>('avatarInput')
const bannerInput = useTemplateRef<HTMLInputElement>('bannerInput')

// Live availability, ignoring the user's own current handle (editing it back to
// itself isn't "taken").
const { status: usernameStatus } = useUsernameAvailability(username, { ignore: () => auth.profile.value?.username })
const {
  message: usernameMessage,
  toneClass: usernameToneClass,
  color: usernameColor,
  icon: usernameIcon
} = useUsernameFeedback(usernameStatus)

// Keep the form in step with the loaded profile.
watch(
  () => auth.profile.value,
  (p) => {
    name.value = p?.display_name ?? ''
    description.value = p?.description ?? ''
    username.value = p?.username ?? ''
  },
  { immediate: true }
)

onMounted(() => {
  if (auth.isAuthenticated.value && !auth.profile.value) void auth.loadProfile()
})

async function onPick(e: Event, bucket: 'avatars' | 'banners') {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // let the same file be re-picked later
  if (!file) return
  const flag = bucket === 'avatars' ? uploadingAvatar : uploadingBanner
  flag.value = true
  const { error } = await auth.uploadImage(file, bucket)
  flag.value = false
  if (error) notify({ level: 'error', title: t('account.profile.uploadFailed'), description: error })
}

async function save() {
  const uname = normalizeUsername(username.value)
  const current = normalizeUsername(auth.profile.value?.username ?? '')
  // Validate only when they actually set or changed the handle.
  if (uname && uname !== current) {
    const fmt = checkUsernameFormat(uname)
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
  const { error } = await auth.updateProfile({
    display_name: name.value.trim() || null,
    description: description.value.trim() || null,
    username: uname || null
  })
  saving.value = false
  if (error) notify({ level: 'error', title: error })
  else notify({ level: 'success', title: t('account.profile.saved') })
}
</script>

<template>
  <!-- Signed out: the full sign-in pitch -->
  <AccountSignInBenefits v-if="!auth.isAuthenticated.value" compact class="p-1" />

  <!-- Signed in: editor -->
  <div v-else class="flex flex-col gap-3">
    <!-- Banner + avatar -->
    <div class="relative">
      <div
        class="h-24 w-full overflow-hidden rounded-md border border-default bg-elevated bg-cover bg-center"
        :style="auth.profile.value?.banner_url ? { backgroundImage: `url(${auth.profile.value.banner_url})` } : undefined"
      >
        <UButton
          icon="i-lucide-image"
          :label="$t('account.profile.banner')"
          color="neutral"
          variant="solid"
          size="xs"
          class="absolute right-1.5 top-1.5 opacity-90"
          :loading="uploadingBanner"
          @click="bannerInput?.click()"
        />
      </div>
      <div class="absolute -bottom-5 left-3">
        <div class="relative">
          <UAvatar
            :src="auth.profile.value?.avatar_url ?? undefined"
            :alt="name || auth.email.value || 'avatar'"
            size="xl"
            class="ring-2 ring-default"
          />
          <UButton
            icon="i-lucide-camera"
            color="neutral"
            variant="solid"
            size="3xs"
            square
            class="absolute -bottom-0.5 -right-0.5"
            :loading="uploadingAvatar"
            :aria-label="$t('account.profile.change')"
            @click="avatarInput?.click()"
          />
        </div>
      </div>
    </div>

    <input ref="avatarInput" type="file" accept="image/*" class="hidden" @change="onPick($event, 'avatars')">
    <input ref="bannerInput" type="file" accept="image/*" class="hidden" @change="onPick($event, 'banners')">

    <div class="mt-5 flex flex-col gap-3">
      <UFormField :label="$t('account.auth.username.label')" :hint="$t('account.profile.usernameHint')">
        <UInput
          :model-value="username"
          autocapitalize="none"
          spellcheck="false"
          :placeholder="$t('account.auth.username.placeholder')"
          :color="usernameColor"
          :highlight="usernameStatus.state === 'taken' || usernameStatus.state === 'invalid'"
          size="sm"
          class="w-full"
          @update:model-value="username = String($event).toLowerCase()"
        >
          <template #leading>
            <span class="text-sm text-dimmed">@</span>
          </template>
          <template #trailing>
            <UIcon v-if="usernameIcon" :name="usernameIcon.name" :class="usernameIcon.class" />
          </template>
        </UInput>
        <p v-if="usernameStatus.state !== 'idle'" class="mt-1 text-xs" :class="usernameToneClass">
          {{ usernameMessage.text }}
        </p>
      </UFormField>
      <UFormField :label="$t('account.profile.displayName')">
        <UInput v-model="name" :placeholder="$t('account.profile.displayNamePlaceholder')" size="sm" class="w-full" />
      </UFormField>
      <UFormField :label="$t('account.profile.description')">
        <UTextarea
          v-model="description"
          :rows="3"
          :placeholder="$t('account.profile.descriptionPlaceholder')"
          size="sm"
          class="w-full"
          autoresize
        />
      </UFormField>
      <UButton
        :label="$t('account.profile.save')"
        icon="i-lucide-check"
        color="primary"
        size="sm"
        class="w-fit"
        :loading="saving"
        @click="save"
      />
    </div>
  </div>
</template>

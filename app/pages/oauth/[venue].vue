<script setup lang="ts">
// OAuth popup landing page. A venue's consent screen (e.g. Strava's) redirects
// here with ?code=…&state=…; the page hands the one-time code back to the
// connect form over the same-origin BroadcastChannel and closes itself. No
// secret ever touches this page — the code is single-use, bound to the state
// the form generated, and exchanged server-side by the venue's proxy route.
import { OAUTH_CHANNEL } from '~/connections/providers/lib/oauthPopup'

const route = useRoute()
const failed = ref(false)

onMounted(() => {
  const q = route.query
  const message = {
    venue: String(route.params.venue ?? ''),
    code: typeof q.code === 'string' ? q.code : '',
    state: typeof q.state === 'string' ? q.state : '',
    error: typeof q.error === 'string' ? q.error : ''
  }
  try {
    const channel = new BroadcastChannel(OAUTH_CHANNEL)
    channel.postMessage(message)
    channel.close()
  } catch {
    failed.value = true
    return
  }
  window.close()
})
</script>

<template>
  <div class="flex min-h-screen items-center justify-center p-6 text-center">
    <p class="max-w-sm text-sm text-muted">
      {{
        failed
          ? 'Could not hand the authorization back to the app — return to the Nexow tab and try again.'
          : 'Authorization received — you can close this window.'
      }}
    </p>
  </div>
</template>

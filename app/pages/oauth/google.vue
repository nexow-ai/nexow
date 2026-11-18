<script setup lang="ts">
// Landing page for the SERVER-OWNED Google flow (Gmail / Google Calendar). Unlike
// /oauth/[venue] there is no code here: the callback already exchanged it and
// stored the tokens encrypted. This page only reports the outcome to the connect
// form over the same-origin BroadcastChannel and closes the popup.
import { GOOGLE_OAUTH_CHANNEL } from '~/connections/providers/lib/googleConnect'

const route = useRoute()
const failed = ref(false)

onMounted(() => {
  const q = route.query
  try {
    const channel = new BroadcastChannel(GOOGLE_OAUTH_CHANNEL)
    channel.postMessage({
      result: typeof q.google === 'string' ? q.google : 'error',
      service: typeof q.service === 'string' ? q.service : ''
    })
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
          ? 'Could not hand the result back to the app — return to the Nexow tab.'
          : 'Done — you can close this window.'
      }}
    </p>
  </div>
</template>

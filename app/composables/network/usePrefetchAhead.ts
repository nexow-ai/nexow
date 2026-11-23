// canPrefetchAhead for the current connection, kept up to date as it changes (a train
// tunnel turning 4G into 2G, Data Saver switched on). Server render and first client
// render agree on `true`; the real value lands on mount.
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { canPrefetchAhead } from '~/utils/network/prefetchAhead'

export function usePrefetchAhead(): Ref<boolean> {
  const allowed = ref(true)
  const read = () => { allowed.value = canPrefetchAhead(navigator.connection) }
  onMounted(() => {
    read()
    navigator.connection?.addEventListener('change', read)
  })
  onBeforeUnmount(() => navigator.connection?.removeEventListener('change', read))
  return allowed
}

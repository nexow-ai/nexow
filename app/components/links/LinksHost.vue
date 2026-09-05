<script lang="ts">
// Module scope (a plain <script> block, so it is evaluated ONCE rather than per
// instance): the election register, oldest mounted host first.
import { ref } from 'vue'

const hosts = ref<symbol[]>([])
</script>

<script setup lang="ts">
// Mounts one hidden LinksRuntime per enabled Wire that has generated code, and loads
// the Wire store so the routing hub (which reads the same useState) has data to route
// with.
//
// ELECTED, not per-canvas. This component sits in DashboardCanvas, and there is one
// canvas PER SCREEN PER WORKSPACE — all of them mounted at once, because screens and
// workspaces slide rather than unmount. So every screen used to build its own iframe
// for every wire: N copies of a runtime that must be a singleton. The hub keys a wire
// to one runtime, so the copies were dead weight — except on teardown, where any one
// of them unmounting unregistered the wire for the whole app and quietly killed it
// until its code changed.
//
// So the instances elect an owner: the first to mount runs the wires, and if it goes
// away the next one takes over. Keeping the tag in the canvas (rather than hoisting it
// to app.vue) keeps wires tied to the surface that has widgets on it, and the election
// makes where it is mounted stop mattering.
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { activeLinkCode } from '~/widgets/db/linkDb'

const { links, load } = useLinks()
const token = Symbol('links-host')

const isOwner = computed(() => hosts.value[0] === token)

onMounted(() => {
  hosts.value = [...hosts.value, token]
  // Every host loads: whichever one wins the election needs the store, and the losers
  // read the same useState singleton, so a second load is a no-op refresh.
  void load()
})
onBeforeUnmount(() => {
  hosts.value = hosts.value.filter((h) => h !== token)
})

const runnable = computed(() =>
  isOwner.value
    ? links.value
      .filter((l) => l.enabled)
      .map((l) => ({ id: l.id, code: activeLinkCode(l) }))
      .filter((l) => l.code)
    : []
)
</script>

<template>
  <div class="hidden">
    <LinksRuntime v-for="l in runnable" :key="l.id" :link-id="l.id" :code="l.code" />
  </div>
</template>

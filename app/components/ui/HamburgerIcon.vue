<script setup lang="ts">
// Three-line mark that morphs into an X. Shared by the header panel strip and
// the widget/group overflow menu — one animation, one origin.
defineProps<{
  /** True while the menu the trigger owns is open. */
  open?: boolean
}>()
</script>

<template>
  <svg
    class="hamburger-icon size-4"
    :class="{ 'is-open': open }"
    viewBox="0 0 16 16"
    aria-hidden="true"
  >
    <rect class="hamburger-icon__line hamburger-icon__top" x="2.5" y="3.5" width="11" height="1.5" rx="0.75" />
    <rect class="hamburger-icon__line hamburger-icon__mid" x="2.5" y="7.25" width="11" height="1.5" rx="0.75" />
    <rect class="hamburger-icon__line hamburger-icon__bot" x="2.5" y="11" width="11" height="1.5" rx="0.75" />
  </svg>
</template>

<style scoped>
/* Lines share one transform-origin so the X lands on the icon centre; mid fades
   while top/bot rotate into place. */
.hamburger-icon__line {
  fill: currentColor;
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 160ms ease;
  transform-box: fill-box;
  transform-origin: center;
}

.hamburger-icon.is-open .hamburger-icon__top {
  transform: translateY(3.75px) rotate(45deg);
}

.hamburger-icon.is-open .hamburger-icon__mid {
  opacity: 0;
  transform: scaleX(0);
}

.hamburger-icon.is-open .hamburger-icon__bot {
  transform: translateY(-3.75px) rotate(-45deg);
}

@media (prefers-reduced-motion: reduce) {
  .hamburger-icon__line {
    transition: none;
  }
}
</style>

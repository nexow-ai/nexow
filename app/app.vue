<script setup lang="ts">
const { dashboards, activeIndex } = useDashboards()

const count = computed(() => dashboards.value.length)
</script>

<template>
  <UApp>
    <div class="flex h-full flex-col bg-default text-default">
      <AppHeader />

      <main class="relative flex-1 overflow-hidden">
        <!-- Horizontal track of screens; slides like OS workspaces. -->
        <div
          class="flex h-full transition-transform duration-500 ease-out"
          :style="{
            width: `${count * 100}%`,
            transform: `translateX(-${activeIndex * (100 / count)}%)`
          }"
        >
          <section
            v-for="d in dashboards"
            :key="d.id"
            class="h-full shrink-0"
            :style="{ width: `${100 / count}%` }"
          >
            <DashboardCanvas :dashboard="d" />
          </section>
        </div>
      </main>
    </div>
  </UApp>
</template>

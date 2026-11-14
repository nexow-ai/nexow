<script setup lang="ts">
// The Connectors panel's "Connected" shelf — the same disclosure the Account
// panel opens its on-device accounts under (AccountSwitcher, embedded), holding
// every venue with a saved credential, across ALL tabs, as a logo-only square.
// Hover/focus lifts a glass plate naming the venue; a click opens its detail.
import { computed, onMounted } from 'vue'
import { getCatalog, tabForVenue, type CatalogVenue } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useVenueConnectionState } from '~/composables/connections/useVenueConnectionState'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const { t } = useI18n({ useScope: 'global' })
const { ensureLoaded } = useConnections()
const { savedVenueIds } = useVenueConnectionState()
const { selectedVenueId, connectionsTab } = useConnectionsPanel()

/** Open by default, like the accounts list. Not an `-open` key on purpose: those
 *  are per-window panel state (windowScope), this is a plain preference. */
const expanded = usePersistedBooleanState('nexow-connectors-shelf-expanded', true)

onMounted(ensureLoaded)

/** Catalog order (alphabetical), so a tile never jumps when another is added. */
const venues = computed<CatalogVenue[]>(() => {
  const ids = savedVenueIds()
  if (!ids.size) return []
  return getCatalog().filter((v) => ids.has(v.id))
})

/** Longest word of a name, in characters — the glass sizes its type so that word
 *  fits the square on one line (hyphenation needs a dictionary that Chrome on
 *  Linux does not ship, so "Interactive" would otherwise snap mid-word). */
function longestWord(name: string): number {
  return Math.max(1, ...name.split(/\s+/).map((w) => w.length))
}

/** Tab first, then the venue: the panel closes a detail its active tab does not
 *  contain, so the reverse order would flash the detail open and shut it. */
function open(venue: CatalogVenue) {
  connectionsTab.value = tabForVenue(venue)
  selectedVenueId.value = venue.id
}
</script>

<template>
  <div v-if="venues.length" class="flex shrink-0 flex-col">
    <UiPanelSubheader class="connected-shelf-subheader !items-center">
      <button
        type="button"
        class="flex h-4 w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-left transition-colors hover:bg-elevated/50"
        :aria-expanded="expanded"
        :aria-label="expanded ? t('connections.connectedShelf.collapse') : t('connections.connectedShelf.expand')"
        @click="expanded = !expanded"
      >
        <span class="flex min-w-0 items-center gap-1 px-2">
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3 shrink-0 text-dimmed transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            :class="expanded ? 'rotate-0' : '-rotate-90'"
          />
          <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('connections.connectedShelf.title') }}
          </span>
        </span>
        <span class="shrink-0 text-[10px] font-semibold tabular-nums text-dimmed">
          {{ venues.length }}
        </span>
      </button>
    </UiPanelSubheader>

    <div
      class="shelf-slot"
      :class="{ 'shelf-slot--open': expanded }"
      :aria-hidden="!expanded"
    >
      <div class="shelf-slot-inner">
        <div class="shelf-body border-b border-default px-2 py-1.5">
          <ul class="shelf-grid" :aria-label="t('connections.connectedShelf.title')">
            <li
              v-for="(v, i) in venues"
              :key="v.id"
              class="shelf-cell"
              :style="{ '--stagger': `${Math.min(i, 12) * 30}ms` }"
            >
              <button
                type="button"
                class="shelf-tile"
                :class="[
                  v.logoUrl
                    ? v.logoFit === 'contain' ? 'bg-white' : 'bg-default'
                    : 'bg-elevated',
                  selectedVenueId === v.id ? 'shelf-tile--active' : ''
                ]"
                :aria-label="v.name"
                :aria-current="selectedVenueId === v.id ? 'true' : undefined"
                :tabindex="expanded ? undefined : -1"
                @click="open(v)"
              >
                <img
                  v-if="v.logoUrl"
                  :src="v.logoUrl"
                  alt=""
                  class="size-full object-center"
                  :class="v.logoFit === 'cover' ? 'object-cover' : 'object-contain p-1.5'"
                  draggable="false"
                />
                <span v-else class="text-base font-semibold text-muted">{{ v.name.charAt(0) }}</span>
                <span class="shelf-glass" aria-hidden="true">
                  <span class="shelf-name" :style="{ '--word': longestWord(v.name) }">{{ v.name }}</span>
                </span>
              </button>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Disclosure toggle is not a tab strip — keep the chrome rule, drop the primary glow
   (same override as the Account panel's switcher). */
:deep(.connected-shelf-subheader) {
  border-bottom-color: var(--ui-border);
  box-shadow: none;
}

/* Jump-free disclosure: 0fr → 1fr animates row height (the AccountSwitcher recipe). */
.shelf-slot {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
  transition:
    grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.22s ease;
}
.shelf-slot--open {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}
.shelf-slot-inner {
  min-height: 0;
  overflow: hidden;
}
.shelf-body {
  transform: translateY(-6px);
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}
.shelf-slot--open .shelf-body {
  transform: translateY(0);
}

/* Squares that fill the row: as many 3.5rem columns as fit, the remainder shared.
   Three rows at most, then the shelf scrolls — it must never push the catalog away. */
.shelf-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(3.5rem, 1fr));
  gap: 0.375rem;
  max-height: calc(3 * 4rem + 2 * 0.375rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.shelf-slot--open .shelf-cell {
  animation: shelf-tile-in 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--stagger, 0ms);
}
@keyframes shelf-tile-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.shelf-tile {
  position: relative;
  display: flex;
  width: 100%;
  aspect-ratio: 1;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid var(--ui-border);
  border-radius: 0.5rem;
  transition: border-color 0.16s ease;
  /* The name's type scales with the square (cqi) — see .shelf-name. */
  container-type: inline-size;
}
.shelf-tile:hover,
.shelf-tile:focus-visible {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, transparent);
}
.shelf-tile:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, transparent);
  outline-offset: 1px;
}
/* The venue whose detail is open below. */
.shelf-tile--active {
  border-color: color-mix(in oklch, var(--ui-primary) 70%, transparent);
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 35%, transparent),
    0 0 14px -6px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

/* The glass: a frosted plate over the logo, fading in with the name on it. No lift,
   no zoom — the tile stays put (hover motion on cards was removed app-wide). */
.shelf-glass {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.1875rem;
  border-radius: inherit;
  background:
    linear-gradient(
      160deg,
      rgb(255 255 255 / 0.2),
      transparent 55%
    ),
    color-mix(in oklch, var(--ui-bg) 40%, transparent);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.28),
    inset 0 0 0 1px rgb(255 255 255 / 0.08);
  backdrop-filter: blur(3px) saturate(1.6);
  -webkit-backdrop-filter: blur(3px) saturate(1.6);
  opacity: 0;
  transition: opacity 0.18s ease;
}
.shelf-tile:hover .shelf-glass,
.shelf-tile:focus-visible .shelf-glass {
  opacity: 1;
}
.shelf-name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
  /* 9px, shrunk just enough that the longest word (--word chars, ~0.62em each)
     fits the plate's inner width on one line; 6.5px floor, then break-word. */
  overflow-wrap: break-word;
  text-align: center;
  font-size: clamp(
    0.40625rem,
    calc((100cqi - 0.375rem) / (var(--word, 6) * 0.62)),
    0.5625rem
  );
  font-weight: 600;
  line-height: 1.15;
  color: var(--ui-text-highlighted);
  /* A halo in the plate's own colour keeps the name legible over a busy logo now
     that the glass lets the logo show through. */
  text-shadow:
    0 0 3px var(--ui-bg),
    0 0 6px color-mix(in oklch, var(--ui-bg) 80%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .shelf-slot,
  .shelf-body,
  .shelf-glass {
    transition: none;
  }
  .shelf-body {
    transform: none;
  }
  .shelf-slot--open .shelf-cell {
    animation: none;
  }
}
</style>

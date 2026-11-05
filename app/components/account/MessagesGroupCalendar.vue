<script setup lang="ts">
// A group's shared calendar (0184), opened from the group thread's header or
// from a date's card in the thread. The month shows each member's days dotted
// in their colour; the chosen day's dates sit under it; "Upcoming" lists what
// is still to come. Everyone adds their own dates and edits only those —
// the mobile app's calendar/group_calendar_screen.dart, same rules.
import { notify } from '~/utils/notify'
import type { DmGroup } from '~/composables/community/useDmGroups'
import {
  addDays,
  eventsOn,
  firstDay,
  formatDay,
  isTimed,
  lastDay,
  memberColors,
  monthGrid,
  parseDay,
  draftProblem,
  upcomingEvents,
  type GroupEvent,
  type GroupEventDraft
} from '~/utils/community/groupEvents'

const props = defineProps<{ group: DmGroup, initialDay?: string | null, focusEventId?: string | null }>()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const cal = useDmGroupEvents(props.group.id)

const today = formatDay(new Date())
const selected = ref(props.initialDay && parseDay(props.initialDay) ? props.initialDay : today)
const month = ref(monthOf(selected.value))
const view = ref<string | null>('month')

function monthOf(day: string): { year: number, month: number } {
  const d = parseDay(day)!
  return { year: d.getFullYear(), month: d.getMonth() }
}

watch(() => props.initialDay, (day) => {
  if (day && parseDay(day)) {
    selected.value = day
    month.value = monthOf(day)
    view.value = 'month'
  }
})

const viewItems = computed(() => [
  { value: 'month', label: t('community.groups.calendar.month'), icon: 'i-lucide-calendar-days' },
  { value: 'upcoming', label: t('community.groups.calendar.upcoming'), icon: 'i-lucide-list' }
])

const colors = computed(() => memberColors(cal.members.value.map((m) => m.id)))
const people = computed(() => new Map(cal.members.value.map((m) => [m.id, m])))
const grid = computed(() => monthGrid(month.value.year, month.value.month))
const weekdays = computed(() => {
  const fmt = new Intl.DateTimeFormat(locale.value, { weekday: 'short' })
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i)))
})
const monthLabel = computed(() =>
  new Intl.DateTimeFormat(locale.value, { month: 'long', year: 'numeric' })
    .format(new Date(month.value.year, month.value.month, 1))
)
const dayEvents = computed(() => eventsOn(cal.events.value, selected.value))
const upcoming = computed(() => upcomingEvents(cal.events.value, today))

function colorOf(id: string): string {
  return colors.value.get(id) ?? '#64748B'
}

function creatorsOn(day: string): string[] {
  const ids: string[] = []
  for (const e of eventsOn(cal.events.value, day)) if (!ids.includes(e.creatorId)) ids.push(e.creatorId)
  return ids
}

function shiftMonth(by: number) {
  const d = new Date(month.value.year, month.value.month + by, 1)
  month.value = { year: d.getFullYear(), month: d.getMonth() }
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  const day = Math.min(parseDay(selected.value)!.getDate(), last)
  selected.value = formatDay(new Date(d.getFullYear(), d.getMonth(), day))
}

function select(day: string) {
  selected.value = day
  const m = monthOf(day)
  if (m.year !== month.value.year || m.month !== month.value.month) month.value = m
}

function longDay(day: string): string {
  return new Intl.DateTimeFormat(locale.value, { weekday: 'long', month: 'long', day: 'numeric' }).format(parseDay(day)!)
}

function shortDay(day: string, weekday = false): string {
  const d = parseDay(day)!
  return new Intl.DateTimeFormat(locale.value, {
    weekday: weekday ? 'short' : undefined,
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'
  }).format(d)
}

function time(iso: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
}

function when(e: GroupEvent, underDay: boolean): string {
  const first = firstDay(e)
  const last = lastDay(e)
  const multi = last > first
  if (underDay && !multi) return isTimed(e) ? `${time(e.startsAt!)} – ${time(e.endsAt!)}` : t('community.groups.calendar.allDay')
  const days = multi ? `${shortDay(first)} – ${shortDay(last)}` : shortDay(first, true)
  if (!isTimed(e)) return days
  return multi
    ? `${shortDay(first)} ${time(e.startsAt!)} – ${shortDay(last)} ${time(e.endsAt!)}`
    : `${days} · ${time(e.startsAt!)} – ${time(e.endsAt!)}`
}

function creatorLine(e: GroupEvent): string {
  const mine = e.creatorId === auth.userId.value
  const p = people.value.get(e.creatorId)
  const who = mine
    ? t('community.groups.calendar.yours')
    : t('community.groups.calendar.addedBy', { name: p?.display_name || p?.username || '…' })
  return e.attendees.length ? `${who} · ${t('community.groups.calendar.going', { n: e.attendees.length })}` : who
}

async function toggleAttend(e: GroupEvent) {
  const { error } = await cal.toggleAttend(e)
  if (error) notify({ level: 'error', title: t('community.groups.calendar.attendFailed') })
}

// ─── Editor ──────────────────────────────────────────────────────────────────

const editorOpen = ref(false)
const editingEvent = ref<GroupEvent | null>(null)
const saving = ref(false)
const problem = ref<string | null>(null)
const confirmingDelete = ref(false)
const draft = reactive<GroupEventDraft>({
  title: '', note: '', allDay: true, startsOn: today, endsOn: today, startTime: '18:00', endTime: '20:00'
})

function hhmm(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function openEditor(e: GroupEvent | null) {
  editingEvent.value = e
  problem.value = null
  Object.assign(draft, e
    ? {
        title: e.title,
        note: e.note ?? '',
        allDay: !isTimed(e),
        startsOn: firstDay(e),
        endsOn: lastDay(e),
        startTime: e.startsAt ? hhmm(e.startsAt) : '18:00',
        endTime: e.endsAt ? hhmm(e.endsAt) : '20:00'
      }
    : { title: '', note: '', allDay: true, startsOn: selected.value, endsOn: selected.value, startTime: '18:00', endTime: '20:00' })
  editorOpen.value = true
}

// Moving the start carries the whole span with it.
let lastStart = draft.startsOn
watch(() => draft.startsOn, (start) => {
  if (!parseDay(start)) return
  const prev = parseDay(lastStart)
  const end = parseDay(draft.endsOn)
  if (prev && end) {
    const span = Math.round((end.getTime() - prev.getTime()) / 86_400_000)
    draft.endsOn = addDays(start, Math.max(0, span))
  }
  lastStart = start
})
watch(editorOpen, (open) => { if (open) lastStart = draft.startsOn })

async function save() {
  const issue = draftProblem(draft)
  if (issue) {
    problem.value = t(`community.groups.calendar.${issue === 'title' ? 'titleRequired' : issue === 'order' ? 'orderProblem' : 'hoursProblem'}`)
    return
  }
  saving.value = true
  try {
    const { error } = editingEvent.value
      ? await cal.update(editingEvent.value.id, { ...draft })
      : await cal.create({ ...draft })
    if (error) {
      problem.value = t('community.groups.calendar.saveFailed')
      return
    }
    editorOpen.value = false
    select(draft.startsOn)
  } finally {
    saving.value = false
  }
}

async function confirmDelete() {
  const target = editingEvent.value
  confirmingDelete.value = false
  if (!target) return
  const { error } = await cal.remove(target.id)
  if (error) {
    notify({ level: 'error', title: t('community.groups.calendar.deleteFailed') })
    return
  }
  editorOpen.value = false
}

onMounted(async () => {
  cal.startRealtime()
  await Promise.all([cal.load(), cal.loadMembers()])
})
</script>

<template>
  <div class="dm-surface flex h-full min-h-0 flex-col">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-default px-2.5 py-2">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.groups.calendar.back')"
        @click="emit('back')"
      />
      <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
        <UIcon name="i-lucide-calendar-days" class="size-4 text-primary" />
      </span>
      <span class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
        {{ t('community.groups.calendar.title') }} · {{ group.title }}
      </span>
      <UButton
        icon="i-lucide-plus"
        color="primary"
        variant="soft"
        size="xs"
        :label="t('community.groups.calendar.add')"
        data-testid="calendar-add"
        @click="openEditor(null)"
      />
    </div>

    <div class="px-3 pt-2">
      <UiSegmentedControl v-model="view" :items="viewItems" fill size="xs" />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-2">
      <div v-if="cal.loading.value && !cal.events.value.length" class="flex justify-center py-8">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>

      <div v-else-if="cal.error.value" class="flex flex-col items-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-triangle-alert" class="size-7 text-warning" />
        <p class="text-sm text-muted">{{ t('community.groups.calendar.loadFailed') }}</p>
        <UButton color="neutral" variant="subtle" size="xs" @click="cal.load()">
          {{ t('community.groups.retry') }}
        </UButton>
      </div>

      <!-- Month -->
      <template v-else-if="view === 'month'">
        <div class="flex items-center gap-1 pb-1">
          <h3 class="min-w-0 flex-1 truncate text-base font-bold capitalize text-highlighted" aria-live="polite">
            {{ monthLabel }}
          </h3>
          <UButton color="neutral" variant="ghost" size="xs" :label="t('community.groups.calendar.today')" @click="select(today)" />
          <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" size="xs" square :aria-label="t('community.groups.calendar.previousMonth')" @click="shiftMonth(-1)" />
          <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" size="xs" square :aria-label="t('community.groups.calendar.nextMonth')" @click="shiftMonth(1)" />
        </div>

        <div class="grid grid-cols-7 text-center text-[11px] font-semibold capitalize text-dimmed" aria-hidden="true">
          <span v-for="w in weekdays" :key="w" class="py-1">{{ w }}</span>
        </div>
        <div class="grid grid-cols-7" role="grid">
          <button
            v-for="day in grid"
            :key="day"
            type="button"
            class="flex h-12 flex-col items-center justify-center gap-0.5 rounded-lg transition hover:bg-elevated/60"
            :aria-pressed="day === selected"
            :aria-label="`${longDay(day)}, ${t('community.groups.calendar.datesOnDay', eventsOn(cal.events.value, day).length)}`"
            :data-testid="`calendar-day-${day}`"
            @click="select(day)"
          >
            <span
              class="flex size-7 items-center justify-center rounded-full text-sm tabular-nums"
              :class="[
                day === selected ? 'bg-primary font-bold text-inverted' : '',
                day === today && day !== selected ? 'font-bold ring-[1.5px] ring-primary' : '',
                parseDay(day)!.getMonth() === month.month ? 'text-highlighted' : 'text-dimmed'
              ]"
            >{{ parseDay(day)!.getDate() }}</span>
            <span class="flex h-1.5 items-center gap-0.5">
              <span
                v-for="id in creatorsOn(day).slice(0, 3)"
                :key="id"
                class="size-[5px] rounded-full"
                :style="{ background: colorOf(id), opacity: parseDay(day)!.getMonth() === month.month ? 1 : 0.45 }"
              />
            </span>
          </button>
        </div>

        <h4 class="px-1 pb-2 pt-4 text-sm font-semibold first-letter:uppercase text-highlighted">{{ longDay(selected) }}</h4>
        <div v-if="!dayEvents.length" class="flex items-start gap-2.5 px-1 py-1">
          <UIcon name="i-lucide-calendar" class="mt-0.5 size-4 shrink-0 text-dimmed" />
          <div>
            <p class="text-sm font-semibold text-toned">{{ t('community.groups.calendar.noDay') }}</p>
            <p class="text-xs text-muted">{{ t('community.groups.calendar.noDayHint') }}</p>
          </div>
        </div>
        <ul v-else class="flex flex-col gap-2">
          <li v-for="e in dayEvents" :key="e.id">
            <AccountMessagesGroupEventTile
              :event="e"
              :when="when(e, true)"
              :creator-line="creatorLine(e)"
              :creator="people.get(e.creatorId) ?? null"
              :color="colorOf(e.creatorId)"
              :mine="e.creatorId === auth.userId.value"
              :going="!!auth.userId.value && e.attendees.includes(auth.userId.value)"
              :focused="e.id === focusEventId"
              @edit="openEditor(e)"
              @attend="toggleAttend(e)"
            />
          </li>
        </ul>
      </template>

      <!-- Upcoming -->
      <template v-else>
        <div v-if="!upcoming.length" class="flex flex-col items-center gap-1 p-8 text-center">
          <UIcon name="i-lucide-calendar-check" class="size-7 text-dimmed" />
          <p class="text-sm font-semibold text-toned">{{ t('community.groups.calendar.noUpcoming') }}</p>
          <p class="text-xs text-muted">{{ t('community.groups.calendar.noUpcomingHint') }}</p>
        </div>
        <ul v-else class="flex flex-col gap-2">
          <li v-for="e in upcoming" :key="e.id">
            <AccountMessagesGroupEventTile
              :event="e"
              :when="when(e, false)"
              :creator-line="creatorLine(e)"
              :creator="people.get(e.creatorId) ?? null"
              :color="colorOf(e.creatorId)"
              :mine="e.creatorId === auth.userId.value"
              :going="!!auth.userId.value && e.attendees.includes(auth.userId.value)"
              :focused="e.id === focusEventId"
              @edit="openEditor(e)"
              @attend="toggleAttend(e)"
            />
          </li>
        </ul>
      </template>
    </div>

    <UiModal
      v-model:open="editorOpen"
      :title="editingEvent ? t('community.groups.calendar.edit') : t('community.groups.calendar.add')"
    >
      <template #body>
        <form class="flex flex-col gap-3" @submit.prevent="save">
          <UFormField :label="t('community.groups.calendar.eventTitle')" name="title" required>
            <UInput
              v-model="draft.title"
              :placeholder="t('community.groups.calendar.eventTitleHint')"
              :maxlength="120"
              autofocus
              class="w-full"
              data-testid="event-title"
            />
          </UFormField>
          <USwitch v-model="draft.allDay" :label="t('community.groups.calendar.allDay')" />
          <div class="grid grid-cols-[4.5rem_1fr_auto] items-center gap-2">
            <span class="text-sm font-medium text-toned">{{ t('community.groups.calendar.starts') }}</span>
            <UInput v-model="draft.startsOn" type="date" class="w-full" />
            <UInput v-if="!draft.allDay" v-model="draft.startTime" type="time" />
            <span v-else />
            <span class="text-sm font-medium text-toned">{{ t('community.groups.calendar.ends') }}</span>
            <UInput v-model="draft.endsOn" type="date" :min="draft.startsOn" class="w-full" />
            <UInput v-if="!draft.allDay" v-model="draft.endTime" type="time" />
            <span v-else />
          </div>
          <UFormField :label="t('community.groups.calendar.note')" name="note">
            <UTextarea v-model="draft.note" :rows="2" autoresize :maxlength="1000" class="w-full" />
          </UFormField>
          <p v-if="problem" class="text-sm text-error" role="alert">{{ problem }}</p>
          <div class="flex items-center gap-2">
            <UButton
              v-if="editingEvent"
              icon="i-lucide-trash-2"
              color="error"
              variant="soft"
              :label="t('community.groups.calendar.delete')"
              @click="confirmingDelete = true"
            />
            <span class="flex-1" />
            <UButton color="neutral" variant="ghost" :label="t('community.groups.calendar.cancel')" @click="editorOpen = false" />
            <UButton type="submit" color="primary" :loading="saving" :label="t('community.groups.calendar.save')" data-testid="event-save" />
          </div>
        </form>
      </template>
    </UiModal>

    <UiConfirmModal
      :open="confirmingDelete"
      :title="t('community.groups.calendar.deleteTitle')"
      :description="t('community.groups.calendar.deleteBody')"
      :confirm-label="t('community.groups.calendar.delete')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { confirmingDelete = v }"
      @confirm="confirmDelete"
    />
  </div>
</template>

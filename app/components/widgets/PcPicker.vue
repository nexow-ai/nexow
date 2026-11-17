<script setup lang="ts">
// Insert PC picker: choose an OS (Windows / Ubuntu / Kali), a size, how a stopped PC
// should persist, accept the acceptable-use terms, and launch. Launching provisions a
// real cloud VM (metered by the minute from the credit ledger), so the terms checkbox is
// required and the hourly credit estimate is shown up front. On success it emits the new
// machine's vm_key for the caller to stamp into the widget's code (pcWidgetCode).

import { computed, ref, watch } from 'vue'
import { VM_OS_CATALOG, VM_SIZE_CATALOG, sizeInfo, osInfo, vmComputeCentsPerHour } from '~/widgets/vm/catalog'
import { creditsPerHourForVm } from '~/codegen/credits'
import { pcWidgetTitle } from '~/utils/dashboard/pcWidget'
import { InsufficientCreditsError } from '~/codegen/credits'
import { VM_USERNAME_RE, VM_PASSWORD_MIN } from '~/widgets/vm/types'
import type { VmOs, VmSize, VmSuspendMode } from '~/widgets/vm/types'

const emit = defineEmits<{
  launched: [{ vmKey: string; os: VmOs; title: string }]
  cancel: []
}>()

const { t } = useI18n({ useScope: 'global' })
const vmStore = useVirtualMachines()

const os = ref<VmOs>('ubuntu')
const size = ref<VmSize>('small')
const suspendMode = ref<VmSuspendMode>('hibernate')
const username = ref('')
const password = ref('')
const acceptedTerms = ref(false)
const needsLogin = computed(() => os.value !== 'windows')
const loginOk = computed(() => !needsLogin.value || (VM_USERNAME_RE.test(username.value) && username.value !== 'root' && password.value.length >= VM_PASSWORD_MIN))
const busy = ref(false)
const error = ref('')
const needCredits = ref(false)

// Windows is sluggish on the small tier, so picking it starts on medium; the
// size buttons still let the person go back down.
watch(os, (next) => {
  if (next === 'windows' && size.value === 'small') size.value = 'medium'
})

const estPerHour = computed(() =>
  creditsPerHourForVm(vmComputeCentsPerHour(osInfo(os.value).provider, size.value, os.value))
)

async function launch(): Promise<void> {
  if (busy.value || !acceptedTerms.value || !loginOk.value) return
  busy.value = true
  error.value = ''
  needCredits.value = false
  try {
    await vmStore.acceptTerms()
    const vm = await vmStore.launch({ os: os.value, size: size.value, suspendMode: suspendMode.value, ...(needsLogin.value ? { username: username.value, password: password.value } : {}) })
    emit('launched', { vmKey: vm.vm_key, os: os.value, title: pcWidgetTitle(os.value) })
  } catch (err) {
    if (err instanceof InsufficientCreditsError) needCredits.value = true
    else error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="flex h-full w-full flex-col gap-3 overflow-auto p-4 text-default">
    <div class="flex items-center justify-between">
      <p class="text-sm font-semibold">{{ t('widget.pc.pickerTitle') }}</p>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-x" :disabled="busy" @click="emit('cancel')" />
    </div>

    <!-- OS -->
    <div class="grid grid-cols-3 gap-2">
      <button
        v-for="o in VM_OS_CATALOG"
        :key="o.os"
        type="button"
        class="flex flex-col items-center gap-1 rounded-lg border p-2 text-center transition"
        :class="os === o.os ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
        :disabled="busy"
        @click="os = o.os"
      >
        <UIcon :name="o.icon" class="size-5" />
        <span class="text-xs font-medium">{{ t(o.labelKey) }}</span>
      </button>
    </div>
    <p class="text-[11px] text-dimmed">{{ t(osInfo(os).blurbKey) }}</p>

    <!-- Size -->
    <div class="grid grid-cols-3 gap-2">
      <button
        v-for="s in VM_SIZE_CATALOG"
        :key="s.size"
        type="button"
        class="rounded-lg border p-2 text-center text-[11px] transition"
        :class="size === s.size ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
        :disabled="busy"
        @click="size = s.size"
      >
        <div class="font-medium">{{ t(s.labelKey) }}</div>
        <div class="text-dimmed">{{ s.vcpu }} vCPU · {{ s.ramGb }} GB · {{ s.diskGb }} GB</div>
      </button>
    </div>

    <!-- Login (Linux only; Windows ships its own) -->
    <div v-if="needsLogin" class="flex flex-col gap-1.5">
      <UInput v-model="username" size="sm" autocomplete="off" :disabled="busy" :placeholder="t('widget.pc.username')" />
      <UInput v-model="password" size="sm" type="password" autocomplete="new-password" :disabled="busy" :placeholder="t('widget.pc.password', { n: VM_PASSWORD_MIN })" />
      <p class="text-[11px] text-dimmed">{{ t('widget.pc.loginHint') }}</p>
    </div>

    <!-- Persistence -->
    <div class="flex gap-2">
      <button
        type="button"
        class="flex-1 rounded-lg border p-2 text-left text-[11px] transition"
        :class="suspendMode === 'hibernate' ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
        :disabled="busy"
        @click="suspendMode = 'hibernate'"
      >
        <div class="font-medium">{{ t('widget.pc.modeHibernate') }}</div>
        <div class="text-dimmed">{{ t('widget.pc.modeHibernateHint') }}</div>
      </button>
      <button
        type="button"
        class="flex-1 rounded-lg border p-2 text-left text-[11px] transition"
        :class="suspendMode === 'keep_alive' ? 'border-primary bg-primary/10' : 'border-default hover:bg-elevated'"
        :disabled="busy"
        @click="suspendMode = 'keep_alive'"
      >
        <div class="font-medium">{{ t('widget.pc.modeKeepAlive') }}</div>
        <div class="text-dimmed">{{ t('widget.pc.modeKeepAliveHint') }}</div>
      </button>
    </div>

    <p class="text-[11px] text-dimmed">{{ t('widget.pc.estimate', { n: estPerHour }) }}</p>

    <!-- Terms -->
    <label class="flex items-start gap-2 text-[11px] text-muted">
      <input v-model="acceptedTerms" type="checkbox" class="mt-0.5" :disabled="busy" >
      <span>{{ t('widget.pc.termsAccept') }}</span>
    </label>

    <p v-if="needCredits" class="text-[11px] text-amber-500">{{ t('widget.pc.needCredits') }}</p>
    <p v-else-if="error" class="text-[11px] text-error">{{ error }}</p>

    <UButton
      block
      color="primary"
      icon="i-lucide-monitor"
      :loading="busy"
      :disabled="!acceptedTerms || !loginOk"
      @click="launch"
    >
      {{ t('widget.pc.launch') }}
    </UButton>
  </div>
</template>

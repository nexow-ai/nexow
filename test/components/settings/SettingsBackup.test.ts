// Backup & restore. Two irreversible things happen here and each has a guard:
//
//   EXPORT WITH SECRETS re-encrypts under a passphrase the user chooses, because
//   the device key is non-portable. A typo in that passphrase makes the backup
//   permanently unrecoverable, which is why it must be confirmed before Export
//   will even run.
//
//   RESTORE REPLACES THIS DEVICE wholesale. It stashes the current state as a
//   recovery snapshot first — and if that stash fails there is NO safety net, so
//   the restore is abandoned rather than attempted. Restoring over an
//   unrecoverable workspace is the failure this whole path exists to prevent.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsBackup from '~/components/settings/SettingsBackup.vue'

interface BackupState {
  launchedFile: Ref<{ text: string } | null>
  claimLaunchedFile: ReturnType<typeof vi.fn>
  saveFile: ReturnType<typeof vi.fn>
  exportBundle: ReturnType<typeof vi.fn>
  parseBundle: ReturnType<typeof vi.fn>
  importBundle: ReturnType<typeof vi.fn>
  seal: ReturnType<typeof vi.fn>
  open: ReturnType<typeof vi.fn>
  saveSnapshot: ReturnType<typeof vi.fn>
  summarize: ReturnType<typeof vi.fn>
}

const { state, notify, WRONG_PASSPHRASE } = vi.hoisted(() => ({
  notify: vi.fn(),
  WRONG_PASSPHRASE: 'WRONG_PASSPHRASE',
  state: {
    claimLaunchedFile: vi.fn(() => null),
    saveFile: vi.fn(async () => 'saved'),
    exportBundle: vi.fn(async () => ({ exportedAt: Date.UTC(2026, 7, 1), includesSecrets: false })),
    parseBundle: vi.fn((text: string) => JSON.parse(text)),
    importBundle: vi.fn(async () => {}),
    seal: vi.fn(async (bundle: unknown) => ({ ...(bundle as object), secretsEnc: 'sealed' })),
    open: vi.fn(async (bundle: unknown) => bundle),
    saveSnapshot: vi.fn(async () => true),
    summarize: vi.fn(() => ({ widgets: 3, library: 0, groups: 0, connections: 0 }))
  } as unknown as BackupState
}))
state.launchedFile = ref<{ text: string } | null>(null)

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))
vi.mock('~/backup', () => ({
  exportBundle: state.exportBundle,
  parseBundle: state.parseBundle,
  importBundle: state.importBundle
}))
vi.mock('~/backup/recovery', () => ({
  saveRecoverySnapshot: state.saveSnapshot,
  summarize: state.summarize
}))
vi.mock('~/backup/passphrase', () => ({
  sealBundleWithPassphrase: state.seal,
  openBundleWithPassphrase: state.open,
  WRONG_PASSPHRASE
}))
mockNuxtImport('useFilePicker', () => () => ({ saveFile: state.saveFile }))
mockNuxtImport('useLaunchedFile', () => () => ({
  launchedFile: state.launchedFile,
  claimLaunchedFile: state.claimLaunchedFile
}))

const reload = vi.fn()
const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.launchedFile.value = null
  vi.clearAllMocks()
  state.claimLaunchedFile.mockReturnValue(null)
  state.saveFile.mockResolvedValue('saved')
  state.exportBundle.mockResolvedValue({ exportedAt: Date.UTC(2026, 7, 1), includesSecrets: false })
  state.parseBundle.mockImplementation((text: string) => JSON.parse(text))
  state.saveSnapshot.mockResolvedValue(true)
  state.summarize.mockReturnValue({ widgets: 3, library: 0, groups: 0, connections: 0 })
  state.seal.mockImplementation(async (bundle: unknown) => ({ ...(bundle as object), secretsEnc: 'sealed' }))
  state.open.mockImplementation(async (bundle: unknown) => bundle)
  Object.defineProperty(window, 'location', {
    value: { ...window.location, reload },
    configurable: true,
    writable: true
  })
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(SettingsBackup, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

const button = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  w.findAllComponents({ name: 'UButton' }).find(b => b.props('label') === label)

/** UiModal teleports its body. */
const body = () => document.body
const modalButton = (label: string) =>
  [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))
const passwordInputs = () => [...body().querySelectorAll<HTMLInputElement>('input[type="password"]')]

async function type(w: Awaited<ReturnType<typeof mount>>, input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await w.vm.$nextTick()
}

/** Tick the include-secrets box. */
async function includeSecrets(w: Awaited<ReturnType<typeof mount>>) {
  w.findComponent({ name: 'UCheckbox' }).vm.$emit('update:modelValue', true)
  await w.vm.$nextTick()
}

/** Hand the component a picked file. */
async function pickFile(w: Awaited<ReturnType<typeof mount>>, text: string) {
  const input = w.find('input[type="file"]')
  Object.defineProperty(input.element, 'files', {
    value: [{ text: async () => text }],
    configurable: true
  })
  await input.trigger('change')
}

describe('SettingsBackup', () => {
  describe('exporting', () => {
    it('exports without secrets by default', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() => expect(state.exportBundle).toHaveBeenCalledWith({ includeSecrets: false }))

      expect(state.seal).not.toHaveBeenCalled()
    })

    it('names the file by the day it was taken', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() => expect(state.saveFile).toHaveBeenCalled())

      expect(state.saveFile.mock.calls[0]![1]).toMatchObject({
        suggestedName: 'nexow-backup-2026-08-01.json',
        mimeType: 'application/json'
      })
    })

    it('confirms when the file is written', async () => {
      const wrapper = await mount()
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith({ level: 'success', title: 'Backup downloaded' }))
    })

    // Closing the save dialog is a decision, not a failure.
    it('says nothing when the user cancels the save dialog', async () => {
      state.saveFile.mockResolvedValueOnce('cancelled')
      const wrapper = await mount()
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() => expect(state.saveFile).toHaveBeenCalled())
      await wrapper.vm.$nextTick()

      expect(notify).not.toHaveBeenCalled()
    })

    it('reports a failed write', async () => {
      state.saveFile.mockResolvedValueOnce('failed')
      const wrapper = await mount()
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', title: 'Export failed' })))
    })
  })

  describe('exporting with secrets', () => {
    // The device key is non-portable, so the passphrase is the only thing that
    // can open this file again.
    it('warns what is included and that the passphrase cannot be recovered', async () => {
      const wrapper = await mount()
      await includeSecrets(wrapper)

      expect(wrapper.text()).toContain('encrypted with a passphrase you choose')
      expect(wrapper.text()).toContain("isn’t stored anywhere and can’t be recovered")
    })

    // A typo would make the backup permanently unopenable, so Export stays dead
    // until the two fields agree.
    it('will not export without a passphrase', async () => {
      const wrapper = await mount()
      await includeSecrets(wrapper)

      expect(button(wrapper, 'Export backup')!.props('disabled')).toBe(true)
    })

    it('will not export while the two entries disagree', async () => {
      const wrapper = await mount()
      await includeSecrets(wrapper)
      const [first, second] = passwordInputs()
      await type(wrapper, first!, 'correct horse')
      await type(wrapper, second!, 'correct hose')

      expect(wrapper.text()).toContain('Passphrases don’t match.')
      expect(button(wrapper, 'Export backup')!.props('disabled')).toBe(true)
    })

    it('seals the bundle once the passphrase is confirmed', async () => {
      const wrapper = await mount()
      await includeSecrets(wrapper)
      const [first, second] = passwordInputs()
      await type(wrapper, first!, 'correct horse')
      await type(wrapper, second!, 'correct horse')

      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() => expect(state.seal).toHaveBeenCalled())
      expect(state.seal.mock.calls[0]![1]).toBe('correct horse')
      expect(state.exportBundle).toHaveBeenCalledWith({ includeSecrets: true })
    })

    // Cancelling the save dialog keeps the passphrase so Export can be retried
    // without retyping it.
    it('keeps the passphrase when the save is cancelled', async () => {
      state.saveFile.mockResolvedValueOnce('cancelled')
      const wrapper = await mount()
      await includeSecrets(wrapper)
      const [first, second] = passwordInputs()
      await type(wrapper, first!, 'correct horse')
      await type(wrapper, second!, 'correct horse')
      await button(wrapper, 'Export backup')!.trigger('click')
      await vi.waitFor(() => expect(state.saveFile).toHaveBeenCalled())
      await wrapper.vm.$nextTick()

      expect(passwordInputs()[0]!.value).toBe('correct horse')
    })
  })

  describe('restoring', () => {
    // Restoring replaces everything; it costs a deliberate second click.
    it('confirms before replacing anything', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))

      expect(body().textContent).toContain('This can’t be undone')
      expect(state.importBundle).not.toHaveBeenCalled()
    })

    // A backup without secrets leaves the current ones alone — worth saying, or
    // the user assumes their keys are about to be wiped.
    it('says a secret-less backup leaves the current keys alone', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() =>
        expect(body().textContent).toContain('doesn’t include connections or API keys'))
    })

    it('reports a file that could not be parsed', async () => {
      state.parseBundle.mockImplementationOnce(() => { throw new Error('not a backup') })
      const wrapper = await mount()
      await pickFile(wrapper, 'garbage')
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({
          level: 'error',
          description: 'not a backup'
        })))
    })

    it('restores and reloads so every store re-reads storage', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(state.importBundle).toHaveBeenCalled())
      expect(reload).toHaveBeenCalled()
    })

    // Restoring over a workspace with no undo copy is the one destructive act
    // with no way back — so if the stash fails, don't restore at all.
    it('takes an undo snapshot before replacing anything', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(state.saveSnapshot).toHaveBeenCalled())
      expect(state.saveSnapshot.mock.calls[0]![1]).toBe('import')
    })

    it('abandons the restore when there is no room for the undo copy', async () => {
      state.saveSnapshot.mockResolvedValueOnce(false)
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({
        level: 'error',
        description: expect.stringContaining('undo copy')
      })))
      expect(state.importBundle).not.toHaveBeenCalled()
      expect(reload).not.toHaveBeenCalled()
    })

    // A device with nothing on it has nothing to lose; a snapshot would just
    // consume storage.
    it('skips the snapshot on an empty device', async () => {
      state.summarize.mockReturnValueOnce({ widgets: 0, library: 0, groups: 0, connections: 0 })
      const wrapper = await mount()
      await pickFile(wrapper, '{"includesSecrets":false}')
      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(state.importBundle).toHaveBeenCalled())
      expect(state.saveSnapshot).not.toHaveBeenCalled()
    })
  })

  describe('restoring a sealed backup', () => {
    const SEALED = '{"includesSecrets":true,"secretsEnc":"sealed"}'

    it('asks for the passphrase and will not proceed without one', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, SEALED)
      await vi.waitFor(() =>
        expect(body().textContent).toContain('passphrase-protected'))

      expect(modalButton('Replace & restore')!.hasAttribute('disabled')).toBe(true)
    })

    it('opens the bundle with the passphrase given', async () => {
      const wrapper = await mount()
      await pickFile(wrapper, SEALED)
      await vi.waitFor(() => expect(body().textContent).toContain('passphrase-protected'))
      await type(wrapper, passwordInputs()[0]!, 'correct horse')

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(state.open).toHaveBeenCalled())
      expect(state.open.mock.calls[0]![1]).toBe('correct horse')
    })

    // A wrong passphrase is a typo, not a dead end — the dialog stays up.
    it('keeps the dialog open on a wrong passphrase', async () => {
      state.open.mockRejectedValueOnce(new Error(WRONG_PASSPHRASE))
      const wrapper = await mount()
      await pickFile(wrapper, SEALED)
      await vi.waitFor(() => expect(body().textContent).toContain('passphrase-protected'))
      await type(wrapper, passwordInputs()[0]!, 'wrong')

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(body().textContent).toContain('Wrong passphrase'))
      expect(state.importBundle).not.toHaveBeenCalled()
      expect(body().textContent).toContain('passphrase-protected')
    })

    it('surfaces any other decryption failure verbatim', async () => {
      state.open.mockRejectedValueOnce(new Error('corrupt payload'))
      const wrapper = await mount()
      await pickFile(wrapper, SEALED)
      await vi.waitFor(() => expect(body().textContent).toContain('passphrase-protected'))
      await type(wrapper, passwordInputs()[0]!, 'x')

      modalButton('Replace & restore')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => expect(body().textContent).toContain('corrupt payload'))
    })
  })

  // "Open with Nexow" on a backup file lands here, and must still cost the same
  // deliberate second click as picking it by hand.
  describe('a file opened from the OS', () => {
    it('raises the same confirmation rather than restoring straight away', async () => {
      state.claimLaunchedFile.mockReturnValue({ text: '{"includesSecrets":false}' })
      const wrapper = await mount()
      state.launchedFile.value = { text: '{"includesSecrets":false}' }
      await wrapper.vm.$nextTick()

      await vi.waitFor(() => expect(body().textContent).toContain('Restore from backup?'))
      expect(state.importBundle).not.toHaveBeenCalled()
    })

    it('reports a launched file that is not a backup', async () => {
      state.claimLaunchedFile.mockReturnValue({ text: 'garbage' })
      state.parseBundle.mockImplementationOnce(() => { throw new Error('not a backup') })
      const wrapper = await mount()
      state.launchedFile.value = { text: 'garbage' }
      await wrapper.vm.$nextTick()

      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))
    })

    // The claim is what stops a second surface also acting on the same file.
    it('claims the file as a backup so nothing else handles it', async () => {
      state.claimLaunchedFile.mockReturnValue({ text: '{"includesSecrets":false}' })
      await mount()

      expect(state.claimLaunchedFile).toHaveBeenCalledWith('backup')
    })
  })
})

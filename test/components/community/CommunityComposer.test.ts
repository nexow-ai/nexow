// The Community feed's post composer. It is a collapsed one-line button until
// there is something to say, and everything below that is about not losing a
// draft or publishing the wrong thing: the composer may only re-collapse after a
// SUCCESSFUL publish, a failed publish has to say why and keep the draft, a
// non-media drop must be refused out loud, and the discovery metadata on an
// attached widget (which is what the marketplace and post search will show) has
// to be editable — and normalised — before the post ships. Everything attached is
// SHOWN before Post: photos and videos as previews from the local files (their
// object URLs released when they leave), a widget as its picture, and the category
// it is filed under picked in plain sight.
//
// The draft store, the widget library and the mention lookup are mocked: each has
// its own suite and all three talk to Supabase / IndexedDB.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import CommunityComposer from '~/components/community/CommunityComposer.vue'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'
import type { PostArtifact } from '~/types/profileFeed'
import type { PostVisibility } from '~/utils/community/postVisibility'
import type { LibraryEntry } from '~/widgets/db'
import type { MentionSuggestion } from '~/composables/community/useMentionSuggestions'

enableAutoUnmount(afterEach)

const notices: AppNotice[] = []
const titles = () => notices.map((n) => n.title)

const body = ref('')
const files = ref<File[]>([])
const artifact = ref<PostArtifact | null>(null)
const visibility = ref<PostVisibility>('public')
const posting = ref(false)
const metaPending = ref(false)
const suggestedCategory = ref<string | null>(null)

const addFiles = vi.fn((list: File[]) => {
  files.value = [...files.value, ...list]
})
const removeFile = vi.fn((index: number) => {
  files.value = files.value.filter((_, i) => i !== index)
})
const attachWidget = vi.fn((_entry: LibraryEntry) => {})
const setArtifactThumbnail = vi.fn((_dataUrl: string, _forVersionId: string | null) => {})
const updateArtifactMeta = vi.fn((_patch: { description?: string, category?: string, tags?: string[] }) => {})
const clearArtifact = vi.fn(() => {
  artifact.value = null
})
/** What the draft looked like at the moment submit() was called — the composer
 *  dissolves the text on click, so this is how we check the send captured it. */
let bodyAtSubmit: string | null = null
const submit = vi.fn(async (): Promise<{ error?: string }> => {
  bodyAtSubmit = body.value
  return {}
})

mockNuxtImport('useCommunityCompose', () => () => ({
  body,
  files,
  artifact,
  visibility,
  posting,
  canPost: computed(() => !posting.value && (!!body.value.trim() || files.value.length > 0 || !!artifact.value)),
  addFiles,
  removeFile,
  attachWidget,
  updateArtifactMeta,
  setArtifactThumbnail,
  metaPending,
  suggestedCategory,
  clearArtifact,
  submit
}))

const library = ref<LibraryEntry[]>([])
const loadLibrary = vi.fn(async () => {})

mockNuxtImport('useWidgetLibrary', () => () => ({ library, loadLibrary }))
const pictures = new Map<string, string>()
mockNuxtImport('useWidgetThumbnails', () => () => ({
  thumbnailFor: () => undefined,
  pictureFor: (id: string) => pictures.get(id),
  ensureThumbnailsLoaded: vi.fn(async () => {})
}))

const mentions = {
  suggestions: ref<MentionSuggestion[]>([]),
  open: ref(false),
  highlighted: ref(0),
  mentionedProfiles: ref<MentionSuggestion[]>([]),
  apply: vi.fn(),
  close: vi.fn(),
  handleKeydown: vi.fn((_e: KeyboardEvent) => false)
}

mockNuxtImport('useMentionSuggestions', () => () => mentions)

function entry(id: string, title: string): LibraryEntry {
  return {
    id,
    title,
    versions: [{ id: `${id}-v1`, prompt: 'p', code: 'export function render(){}', createdAt: 1 }],
    activeVersionId: `${id}-v1`,
    createdAt: 1,
    updatedAt: 1
  }
}

function widgetArtifact(over: Partial<PostArtifact> = {}): PostArtifact {
  return {
    kind: 'widget',
    title: 'Price ticker',
    versions: [],
    activeVersionId: null,
    description: 'Shows a price',
    category: 'markets',
    tags: ['btc'],
    ...over
  }
}

const file = (name: string, type: string) => new File(['x'], name, { type })

beforeEach(() => {
  body.value = ''
  files.value = []
  artifact.value = null
  visibility.value = 'public'
  posting.value = false
  metaPending.value = false
  suggestedCategory.value = null
  pictures.clear()
  library.value = []
  mentions.open.value = false
  mentions.suggestions.value = []
  mentions.mentionedProfiles.value = []
  bodyAtSubmit = null
  // happy-dom only addresses its own Blobs; the composer just needs a URL per file.
  let seq = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:preview-${++seq}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  notices.length = 0
  clearNotifyThrottle()
  registerNotifySink((n) => { notices.push(n) })
  vi.clearAllMocks()
})

// The off-screen capture stage is real infrastructure (mounts a live widget
// runtime to rasterize a picture) unrelated to what this file tests; stubbed
// out so picking a widget doesn't try to drive a real sandboxed runtime.
// The live widget preview (shown while no picture exists) is the same sandbox runtime.
const mount = (): Promise<VueWrapper> =>
  mountSuspended(CommunityComposer, {
    global: { stubs: { WidgetsThumbnailStage: true, CommunityWidgetPreview: { template: '<div />' } } }
  }) as unknown as Promise<VueWrapper>

const button = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((b) => b.text().includes(label))

const postButton = (wrapper: VueWrapper) => button(wrapper, 'Post')!

const dragEvent = (types: string[], dropped: File[] = []) => ({
  dataTransfer: { types, files: dropped, dropEffect: '' }
})

describe('CommunityComposer — collapsing', () => {
  it('starts as a one-line prompt with no writing surface', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Share something with the community…')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('opens the writing surface when the prompt is clicked', async () => {
    const wrapper = await mount()
    await button(wrapper, 'Share something with the community…')!.trigger('click')
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('stays open on its own while a draft exists', async () => {
    body.value = 'half-written thought'
    const wrapper = await mount()
    expect(wrapper.find('textarea').exists()).toBe(true)
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('half-written thought')
  })

  it('stays open for a media-only draft too', async () => {
    files.value = [file('chart.png', 'image/png')]
    const wrapper = await mount()
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('loads the widget library on mount so the attach menu is ready', async () => {
    await mount()
    expect(loadLibrary).toHaveBeenCalled()
  })
})

describe('CommunityComposer — publishing', () => {
  it('will not post an empty draft', async () => {
    const wrapper = await mount()
    expect(postButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('posts a written draft and tells the feed to refresh', async () => {
    body.value = 'hello community'
    const wrapper = await mount()
    expect(postButton(wrapper).attributes('disabled')).toBeUndefined()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('posted')).toHaveLength(1)
  })

  it('sends the text before dissolving it, never an emptied draft', async () => {
    // Post routes through the vanish animation, which clears the field. The send
    // has to have read the draft first or the post would go out blank.
    body.value = 'hello community'
    const wrapper = await mount()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(bodyAtSubmit).toBe('hello community')
  })

  it('folds back to the one-line prompt once the post lands', async () => {
    body.value = 'hello community'
    const wrapper = await mount()
    await postButton(wrapper).trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.text()).toContain('Share something with the community…')
  })

  it('leaves the composer open when the publish failed', async () => {
    const wrapper = await mount()
    await button(wrapper, 'Share something with the community…')!.trigger('click')
    body.value = 'hello community'
    await nextTick()
    submit.mockResolvedValueOnce({ error: 'failed' })
    await postButton(wrapper).trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('publishes a media-only draft with nothing to dissolve', async () => {
    files.value = [file('chart.png', 'image/png')]
    const wrapper = await mount()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('posted')).toHaveLength(1)
  })

  it('says why a publish failed and does not claim the feed changed', async () => {
    body.value = 'hello community'
    submit.mockResolvedValueOnce({ error: 'failed' })
    const wrapper = await mount()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(notices[0]?.level).toBe('error')
    expect(titles()).toContain('Could not publish your post.')
    expect(wrapper.emitted('posted')).toBeUndefined()
  })

  it('names the sign-in wall rather than a generic failure', async () => {
    body.value = 'hello community'
    submit.mockResolvedValueOnce({ error: 'notSignedIn' })
    const wrapper = await mount()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(titles()).toContain('Sign in to post.')
    expect(wrapper.emitted('posted')).toBeUndefined()
  })

  it('locks the button while a post is in flight', async () => {
    body.value = 'hello community'
    posting.value = true
    const wrapper = await mount()
    expect(postButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('shows the audience the post will go to', async () => {
    const wrapper = await mount()
    expect(button(wrapper, 'Public')).toBeTruthy()
    visibility.value = 'friends'
    await nextTick()
    expect(button(wrapper, 'Friends')).toBeTruthy()
    expect(button(wrapper, 'Public')).toBeUndefined()
  })
})

describe('CommunityComposer — attached media', () => {
  it('previews each staged file before posting and removes the one asked', async () => {
    files.value = [file('chart.png', 'image/png'), file('clip.mp4', 'video/mp4')]
    const wrapper = await mount()
    const items = wrapper.findAll('[data-testid="composer-media-item"]')
    expect(items).toHaveLength(2)
    // The photo as a picture, the video as a video — from the local file.
    expect(items[0]!.find('img').attributes('src')).toMatch(/^blob:/)
    expect(items[1]!.find('video').attributes('src')).toMatch(/^blob:.*#t=0\.1$/)
    expect(wrapper.text()).toContain('2 / 8')
    await wrapper.find('button[aria-label="Remove clip.mp4"]').trigger('click')
    expect(removeFile).toHaveBeenCalledWith(1)
  })

  it('gives a single photo the big preview', async () => {
    files.value = [file('chart.png', 'image/png')]
    const wrapper = await mount()
    const items = wrapper.findAll('[data-testid="composer-media-item"]')
    expect(items).toHaveLength(1)
    expect(items[0]!.classes()).toContain('max-h-64')
    expect(wrapper.text()).not.toContain('1 / 8')
  })

  it('releases a preview\'s object URL once its file leaves the draft', async () => {
    files.value = [file('a.png', 'image/png'), file('b.png', 'image/png')]
    const wrapper = await mount()
    const src = wrapper.findAll('[data-testid="composer-media-item"] img')[1]!.attributes('src')
    files.value = files.value.slice(0, 1)
    await nextTick()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(src)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('offers a drop target and opens up as soon as files are dragged over', async () => {
    const wrapper = await mount()
    await wrapper.trigger('dragenter', dragEvent(['Files']))
    expect(wrapper.text()).toContain('Drop media to attach')
    expect(wrapper.find('textarea').exists()).toBe(true)
  })

  it('ignores a drag that is not carrying files', async () => {
    const wrapper = await mount()
    await wrapper.trigger('dragenter', dragEvent(['text/plain']))
    expect(wrapper.text()).not.toContain('Drop media to attach')
  })

  it('takes dropped images and videos', async () => {
    const wrapper = await mount()
    const dropped = [file('chart.png', 'image/png'), file('clip.mp4', 'video/mp4')]
    await wrapper.trigger('drop', dragEvent(['Files'], dropped))
    expect(addFiles).toHaveBeenCalledTimes(1)
    expect(addFiles.mock.calls[0]![0]).toHaveLength(2)
    expect(wrapper.text()).not.toContain('Drop media to attach')
  })

  it('refuses a dropped document out loud instead of silently dropping it', async () => {
    const wrapper = await mount()
    await wrapper.trigger('drop', dragEvent(['Files'], [file('notes.pdf', 'application/pdf')]))
    expect(addFiles).not.toHaveBeenCalled()
    expect(titles()).toContain('Only image and video files are supported.')
    expect(notices[0]?.level).toBe('error')
  })

  it('clears the drop hint when the drag leaves again', async () => {
    const wrapper = await mount()
    await wrapper.trigger('dragenter', dragEvent(['Files']))
    await wrapper.trigger('dragleave', dragEvent(['Files']))
    expect(wrapper.text()).not.toContain('Drop media to attach')
  })
})

describe('CommunityComposer — attached widget', () => {
  it('says the library is empty rather than showing a blank menu', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Attach a widget"]').trigger('click')
    await nextTick()
    expect(document.body.textContent).toContain('No saved widgets yet.')
  })

  it('attaches the widget picked from the library', async () => {
    library.value = [entry('w1', 'Order book'), entry('w2', 'Watchlist')]
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Attach a widget"]').trigger('click')
    await nextTick()
    const row = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Watchlist'))!
    expect(row).toBeTruthy()
    row.click()
    await nextTick()
    expect(attachWidget).toHaveBeenCalledTimes(1)
    expect(attachWidget.mock.calls[0]![0]!.title).toBe('Watchlist')
  })

  it('shows the attachment and lets it be taken back off', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Price ticker')
    expect(wrapper.text()).toContain('Widget')
    await wrapper.find('button[aria-label="Remove widget"]').trigger('click')
    expect(clearArtifact).toHaveBeenCalledTimes(1)
  })

  it('previews the widget as the picture its post will carry', async () => {
    artifact.value = widgetArtifact({ thumbnail: 'data:image/png;base64,AAAA' })
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="composer-widget-picture"]').attributes('src')).toBe('data:image/png;base64,AAAA')
    expect(wrapper.find('[data-testid="composer-widget-live"]').exists()).toBe(false)
  })

  it('runs the widget itself while its picture is still being taken', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="composer-widget-picture"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-widget-live"]').exists()).toBe(true)
  })

  it('files the widget under a category the author picks, marking the suggested one', async () => {
    artifact.value = widgetArtifact({ category: 'markets' })
    suggestedCategory.value = 'markets'
    const wrapper = await mount()
    const radios = wrapper.findAll('[role="radio"]')
    expect(radios).toHaveLength(11)
    const markets = radios.find((r) => r.text().includes('Markets'))!
    expect(markets.attributes('aria-checked')).toBe('true')
    expect(markets.find('[aria-label="Suggested"]').exists()).toBe(true)

    await radios.find((r) => r.text().includes('Fun'))!.trigger('click')
    expect(updateArtifactMeta).toHaveBeenCalledWith({ category: 'fun' })
  })

  it('shows each saved widget\'s picture in the picker', async () => {
    library.value = [entry('w1', 'Order book')]
    pictures.set('w1', 'data:image/png;base64,BBBB')
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Attach a widget"]').trigger('click')
    await nextTick()
    const row = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Order book'))!
    expect(row.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,BBBB')
  })

  it('waits for the AI-completed details instead of showing empty fields', async () => {
    artifact.value = widgetArtifact()
    metaPending.value = true
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Completing widget details…')
    expect(wrapper.find('textarea[placeholder^="What does this widget do"]').exists()).toBe(false)
  })

  it('prefills the reviewable discovery metadata', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    const description = wrapper.find('textarea[placeholder^="What does this widget do"]')
    expect((description.element as HTMLTextAreaElement).value).toBe('Shows a price')
    const tags = wrapper.find('input[placeholder="tags, comma, separated"]')
    expect((tags.element as HTMLInputElement).value).toBe('btc')
  })

  it('saves an edited description onto the attachment', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    await wrapper.find('textarea[placeholder^="What does this widget do"]').setValue('Live BTC price')
    expect(updateArtifactMeta).toHaveBeenCalledWith({ description: 'Live BTC price' })
  })

  it('normalises typed tags: lowercase, de-hashed, de-duplicated, capped', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    await wrapper.find('input[placeholder="tags, comma, separated"]').setValue('#BTC, btc; Price , , Chart')
    expect(updateArtifactMeta).toHaveBeenCalledWith({ tags: ['btc', 'price', 'chart'] })

    await wrapper.find('input[placeholder="tags, comma, separated"]')
      .setValue('a,b,c,d,e,f,g,h,i,j')
    expect(updateArtifactMeta).toHaveBeenLastCalledWith({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] })
  })

  it('makes an attachment enough to post on its own', async () => {
    artifact.value = widgetArtifact()
    const wrapper = await mount()
    expect(postButton(wrapper).attributes('disabled')).toBeUndefined()
    await postButton(wrapper).trigger('click')
    await nextTick()
    expect(submit).toHaveBeenCalledTimes(1)
  })
})

describe('CommunityComposer — mentions', () => {
  it('shows the suggestion list only while the lookup is open', async () => {
    body.value = 'hey @ad'
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('Ada Lovelace')

    mentions.suggestions.value = [{ id: 'p1', username: 'ada', display_name: 'Ada Lovelace', avatar_url: null }]
    mentions.open.value = true
    await nextTick()
    expect(wrapper.text()).toContain('Ada Lovelace')
  })

  it('confirms which mentions actually resolved to people', async () => {
    body.value = 'hey @ada'
    mentions.mentionedProfiles.value = [
      { id: 'p1', username: 'ada', display_name: 'Ada Lovelace', avatar_url: null }
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('ada')
  })

  it('gives the suggestion list first refusal on keys typed in the draft', async () => {
    body.value = 'hey @ad'
    const wrapper = await mount()
    await wrapper.find('textarea').trigger('keydown', { key: 'ArrowDown' })
    expect(mentions.handleKeydown).toHaveBeenCalled()
  })
})

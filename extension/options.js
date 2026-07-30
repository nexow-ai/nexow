// Where the extension sends shares. Only the origin is kept — the path is
// always /share, so a pasted deep link cannot redirect the button somewhere
// unexpected.
const DEFAULT_BASE_URL = 'https://nexow.ai'

const input = document.getElementById('baseUrl')
const status = document.getElementById('status')

function normalize(value) {
  const raw = (value || '').trim()
  if (!raw) return DEFAULT_BASE_URL
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.origin
  } catch {
    return null
  }
}

chrome.storage.sync.get('baseUrl').then((stored) => {
  input.value = stored?.baseUrl || DEFAULT_BASE_URL
})

document.getElementById('save').addEventListener('click', async () => {
  const normalized = normalize(input.value)
  if (!normalized) {
    status.textContent = 'Not a valid address'
    status.style.color = '#ef4444'
    return
  }
  input.value = normalized
  await chrome.storage.sync.set({ baseUrl: normalized })
  status.textContent = 'Saved'
  status.style.color = '#22c55e'
  setTimeout(() => { status.textContent = '' }, 1500)
})

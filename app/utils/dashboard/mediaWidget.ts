import { imageWidgetTitle } from '~/utils/dashboard/imageWidget'

/** A file the empty-widget media tile can show without going through the image starter. */
export type MediaWidgetKind = 'video' | 'audio' | 'pdf' | 'word' | 'excel'

export interface MediaWidgetInput {
  url: string
  title?: string
  kind: MediaWidgetKind
  /** Shown on the document card (PDF / Word / Excel). Ignored for video and audio. */
  kindLabel?: string
  /** The document card's open link. Ignored for video and audio. */
  openLabel?: string
}

const MEDIA_KINDS: readonly MediaWidgetKind[] = ['video', 'audio', 'pdf', 'word', 'excel']

/** The `const media = {…};` line mediaWidgetCode writes, on its own line. */
const MEDIA_PAYLOAD_RE = /^ {2}const media = (\{.*\});$/m

/**
 * The file of a widget that is EXACTLY the media-file starter (video, audio, PDF, Word,
 * Excel) — or null for anything else. Round-trip against mediaWidgetCode, like
 * readImageWidget, so a generated widget that happens to play a <video> stays code.
 */
export function readMediaWidget(code: string | null | undefined): MediaWidgetInput | null {
  if (!code) return null
  const payload = MEDIA_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { url, title, kind, kindLabel, openLabel } = parsed as Record<string, unknown>
  if (typeof url !== 'string' || typeof title !== 'string') return null
  if (!MEDIA_KINDS.includes(kind as MediaWidgetKind)) return null
  if (typeof kindLabel !== 'string' || typeof openLabel !== 'string') return null
  const input: MediaWidgetInput = { url, title, kind: kind as MediaWidgetKind, kindLabel, openLabel }
  return mediaWidgetCode(input) === code ? input : null
}

/**
 * A widget that plays or presents one uploaded file.
 *
 * Video and audio use <video>/<audio>: the sandbox allows the storage origin on
 * media-src, so they play in place. PDF, Word, and Excel cannot render inside
 * that sandbox (frame-src falls through to default-src 'none', and Office files
 * have no browser player), so those become a card whose link asks the host to
 * open the file in a real tab.
 */
export function mediaWidgetCode(input: MediaWidgetInput): string {
  const media = {
    url: input.url,
    title: imageWidgetTitle(input.title),
    kind: input.kind,
    kindLabel: input.kindLabel || input.kind.toUpperCase(),
    openLabel: input.openLabel || 'Open'
  }

  return `export async function render(ctx) {
  const { mount, theme } = ctx;
  const media = ${JSON.stringify(media)};
  const colors = theme && theme.colors ? theme.colors : {};
  const ink = colors.text || colors.foreground || '#0f172a';
  const bg = colors.background || '#ffffff';
  const line = colors.grid || 'rgba(148,163,184,.28)';

  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;overflow:hidden;';

  const frame = document.createElement('div');
  frame.style.cssText = [
    'width:100%',
    'height:100%',
    'box-sizing:border-box',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'overflow:hidden',
    'background:' + bg,
    'color:' + ink,
    'border:1px solid ' + line,
    'border-radius:8px'
  ].join(';');

  if (media.kind === 'video') {
    const video = document.createElement('video');
    video.src = media.url;
    video.controls = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;background:#000';
    frame.appendChild(video);
  } else if (media.kind === 'audio') {
    const stack = document.createElement('div');
    stack.style.cssText = 'display:flex;flex-direction:column;gap:12px;width:min(100%,28rem);padding:16px;box-sizing:border-box';
    const title = document.createElement('div');
    title.textContent = media.title;
    title.style.cssText = 'font:600 14px/1.3 system-ui,sans-serif;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const audio = document.createElement('audio');
    audio.src = media.url;
    audio.controls = true;
    audio.style.cssText = 'width:100%';
    stack.appendChild(title);
    stack.appendChild(audio);
    frame.appendChild(stack);
  } else {
    const stack = document.createElement('div');
    stack.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px;width:min(100%,20rem);padding:16px;box-sizing:border-box;text-align:center';
    const badge = document.createElement('div');
    badge.textContent = media.kindLabel;
    badge.style.cssText = 'font:700 11px/1 system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase;padding:6px 8px;border-radius:6px;border:1px solid ' + line;
    const title = document.createElement('div');
    title.textContent = media.title;
    title.style.cssText = 'font:600 14px/1.3 system-ui,sans-serif;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const open = document.createElement('a');
    open.href = media.url;
    open.textContent = media.openLabel;
    open.setAttribute('data-nexow-open', 'tab');
    open.style.cssText = 'font:600 12px/1 system-ui,sans-serif;color:' + ink + ';text-decoration:none;padding:8px 12px;border-radius:999px;border:1px solid ' + line;
    stack.appendChild(badge);
    stack.appendChild(title);
    stack.appendChild(open);
    frame.appendChild(stack);
  }

  mount.appendChild(frame);
}
`
}

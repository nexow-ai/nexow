export interface ImageWidgetInput {
  url: string
  title?: string
}

const IMAGE_EXTENSION_RE = /\.[a-z0-9]{1,12}$/i

export function imageWidgetTitle(fileName: string | undefined): string {
  const name = (fileName ?? '').trim().replace(IMAGE_EXTENSION_RE, '').trim()
  return name || 'Image'
}

/** The `const image = {…};` line imageWidgetCode writes, on its own line. */
const IMAGE_PAYLOAD_RE = /^ {2}const image = (\{.*\});$/m

/**
 * The URL and title of a widget that is EXACTLY the photo-drop starter — or
 * null for anything else. Round-trip against imageWidgetCode so a generated
 * widget that happens to render an <img> is not reduced to a shareable photo.
 */
export function readImageWidget(code: string | null | undefined): ImageWidgetInput | null {
  if (!code) return null
  const payload = IMAGE_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { url, title } = parsed as { url?: unknown; title?: unknown }
  if (typeof url !== 'string' || typeof title !== 'string') return null
  const input: ImageWidgetInput = { url, title }
  return imageWidgetCode(input) === code ? input : null
}

export function imageWidgetCode(input: ImageWidgetInput): string {
  const image = {
    url: input.url,
    title: imageWidgetTitle(input.title)
  }

  return `export async function render(ctx) {
  const { mount, theme } = ctx;
  const image = ${JSON.stringify(image)};
  const colors = theme && theme.colors ? theme.colors : {};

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
    'background:' + (colors.background || '#ffffff'),
    'border:1px solid ' + (colors.grid || 'rgba(148,163,184,.28)'),
    'border-radius:8px'
  ].join(';');

  const img = document.createElement('img');
  img.src = image.url;
  img.alt = image.title || 'Image';
  img.draggable = false;
  img.style.cssText = [
    'display:block',
    'width:100%',
    'height:100%',
    'object-fit:contain',
    'user-select:none'
  ].join(';');

  frame.appendChild(img);
  mount.appendChild(frame);
}
`
}

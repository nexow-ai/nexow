export interface ImageWidgetInput {
  url: string
  title?: string
}

const IMAGE_EXTENSION_RE = /\.[a-z0-9]{1,12}$/i

export function imageWidgetTitle(fileName: string | undefined): string {
  const name = (fileName ?? '').trim().replace(IMAGE_EXTENSION_RE, '').trim()
  return name || 'Image'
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

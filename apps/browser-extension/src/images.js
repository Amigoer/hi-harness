import { call, translate } from './shared.js';

const visible = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries)
      if (isIntersecting) {
        visible.unobserve(target);
        void target.load();
      }
  },
  { rootMargin: '80px' },
);
class BrowserImage extends HTMLElement {
  connectedCallback() {
    if (!this.loaded) visible.observe(this);
  }
  disconnectedCallback() {
    visible.unobserve(this);
  }
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    const { image, owner, destination, lang } = this.context;
    const img = this.querySelector('img'),
      link = this.querySelector('a');
    try {
      const { base64, mime } = await call('readImage', { owner, payload: { destination, image } });
      img.src = 'data:' + mime + ';base64,' + base64;
      await img.decode();
      const viewport = this.closest('#messages');
      const atEnd =
        viewport && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 32;
      img.hidden = false;
      if (atEnd) viewport.scrollTop = viewport.scrollHeight;
      link.href = img.src;
      link.download = image.name;
    } catch {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'image-retry';
      retry.textContent = translate(lang, 'imageUnavailable') + ' · ' + translate(lang, 'retry');
      retry.onclick = () => {
        retry.remove();
        this.loaded = false;
        void this.load();
      };
      this.append(retry);
    }
  }
}
customElements.define('hh-browser-image', BrowserImage);
export function imageTile(image, owner, destination, lang, remove) {
  const tile = document.createElement('hh-browser-image'),
    link = document.createElement('a'),
    img = document.createElement('img');
  tile.context = { image, owner, destination, lang };
  link.title = link.ariaLabel = translate(lang, 'saveImage') + ' · ' + image.name;
  img.alt = image.name;
  img.hidden = true;
  img.decoding = 'async';
  link.append(img);
  tile.append(link);
  if (remove) {
    const button = document.createElement('button'),
      x = document.createElement('span');
    button.type = 'button';
    button.className = 'remove-image icon';
    button.ariaLabel = button.title = translate(lang, 'removeImage') + ' · ' + image.name;
    x.className = 'cross';
    x.ariaHidden = 'true';
    button.append(x);
    button.onclick = remove;
    tile.append(button);
  }
  return tile;
}
export async function importImage(file, owner, id) {
  // Other windows wait with a File handle, before allocating base64 or occupying the native port.
  return navigator.locks.request('hi-browser-image-upload', async () => {
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(file);
    });
    const name = (file.name || 'image').split(/[\\/]/).pop();
    return call('uploadImage', {
      owner,
      payload: { id, name, base64: encoded.slice(encoded.indexOf(',') + 1) },
    });
  });
}

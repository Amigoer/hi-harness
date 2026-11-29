import { t } from './locale.js';
import { LoadingSpinner } from './loading.js';
import { useEffect, useState } from 'react';
import { desktopIdentity } from './account-client.js';

export interface Attachment {
  path: string;
  name: string;
  kind: 'file' | 'image';
}
export async function attachmentRequest<T>(
  method: string,
  input: Record<string, unknown> = {},
  expectedIdentity?: string | null,
): Promise<T> {
  const { desktopIdentity } = await import('./account-client.js');
  const bridge = window.webkit?.messageHandlers?.hh;
  if (!bridge) throw new Error(t('desktop.attachments.nativeRequired'));
  return (await bridge.postMessage({
    method,
    ...input,
    identity: expectedIdentity === undefined ? desktopIdentity() : expectedIdentity,
  })) as T;
}
export function attachmentMarkdown(file: Attachment) {
  const name = file.name.replace(/[\[\]\\]/g, '\\$&');
  return (
    (file.kind === 'image' ? '!' : '') +
    '[' +
    name +
    '](<' +
    file.path
      .split('/')
      .map((part) =>
        encodeURIComponent(part).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
      )
      .join('/') +
    '>)'
  );
}
export function attachmentSummary(text: string): string {
  return text.replace(
    /(!?)\[((?:\\.|[^\]\\])*)\]\(<(\/[^>\r\n]+)>\)/g,
    (source, image, name, path) =>
      image || path.includes('/.hh-attachments/')
        ? `${image ? t('desktop.attachments.imageMarker') : t('desktop.attachments.fileMarker')} ${name.replace(/\\([\[\]\\])/g, '$1')}`
        : source,
  );
}
// The draft and the sent bubble share the authorized local image.
const imagePreviews = new Map<string, string>();
const imageRequests = new Map<string, Promise<string>>();
let previewBytes = 0;
function readImagePreview(
  key: string,
  path: string,
  identity: string | null,
  messageImage: boolean,
  conversationId: string | undefined,
) {
  const pending = imageRequests.get(key);
  if (pending) return pending;
  const request = attachmentRequest<string>(
    messageImage ? 'readMessageImage' : 'readImage',
    { path, ...(conversationId ? { conversationId } : {}) },
    identity,
  )
    .then((source) => {
      if (source.length > 28_000_000 || identity !== desktopIdentity()) return source;
      while (imagePreviews.size >= 24 || previewBytes + source.length > 28_000_000) {
        const oldest = imagePreviews.keys().next().value!;
        previewBytes -= imagePreviews.get(oldest)!.length;
        imagePreviews.delete(oldest);
      }
      imagePreviews.set(key, source);
      previewBytes += source.length;
      return source;
    })
    .finally(() => imageRequests.delete(key));
  imageRequests.set(key, request);
  return request;
}
export function ChatImage({
  path,
  name,
  conversationId,
  messageImage = false,
  linked = false,
}: {
  path: string;
  name: string;
  conversationId?: string | undefined;
  messageImage?: boolean;
  linked?: boolean;
}) {
  const identity = desktopIdentity();
  const key = JSON.stringify([identity, path, messageImage, conversationId]);
  const [loaded, setLoaded] = useState<{ key: string; source: string }>();
  const [error, setError] = useState('');
  const source = (loaded?.key === key ? loaded.source : undefined) ?? imagePreviews.get(key);
  useEffect(() => {
    if (source) return;
    let active = true;
    setError('');
    readImagePreview(key, path, identity, messageImage, conversationId).then(
      (value) => {
        if (active && identity === desktopIdentity()) setLoaded({ key, source: value });
      },
      () => {
        if (active) setError(t('desktop.attachments.imageUnavailable'));
      },
    );
    return () => {
      active = false;
    };
  }, [identity, key, path, source, messageImage, conversationId]);
  const content = source ? (
    <img src={source} alt={name} />
  ) : (
    <span
      className="chat-image-placeholder"
      aria-label={error || t('desktop.attachments.loadingImage')}
    >
      {!error && <LoadingSpinner />}
    </span>
  );
  const imageData = { 'data-image-path': path, 'data-message-image': messageImage || undefined };
  return (
    <span className="chat-image" {...(linked ? imageData : {})}>
      {linked ? (
        content
      ) : (
        <button
          type="button"
          {...imageData}
          aria-label={t('desktop.attachments.openImagePreview', { name })}
          disabled={!source}
          onClick={() =>
            void attachmentRequest(messageImage ? 'previewMessageImage' : 'previewImage', {
              path,
              ...(conversationId ? { conversationId } : {}),
            }).catch(() => setError(t('desktop.attachments.previewUnavailable')))
          }
        >
          {content}
        </button>
      )}
      {error && <span role="status">{error}</span>}
    </span>
  );
}
export async function savePastedFiles(files: File[], clipboard = false): Promise<Attachment[]> {
  const { desktopIdentity } = await import('./account-client.js');
  const identity = desktopIdentity();
  if (files.length > 8) throw new Error(t('desktop.attachments.limit'));
  if (clipboard && files.length === 1) {
    const gif = await attachmentRequest<Attachment | null>('pasteGif', {}, identity);
    if (gif) return [gif];
  }
  // Read sequentially so multiple large clipboard images do not multiply peak memory.
  const result: Attachment[] = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) throw new Error(t('desktop.attachments.sizeLimit'));
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]!);
      reader.onerror = () => reject(new Error(t('desktop.attachments.readFailed')));
      reader.readAsDataURL(file);
    });
    result.push(
      await attachmentRequest<Attachment>(
        'saveAttachment',
        {
          name: file.name || t('desktop.attachments.pastedImageName'),
          base64,
        },
        identity,
      ),
    );
  }
  return result;
}

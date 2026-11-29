import { t } from './locale.js';
import { attachmentRequest } from './attachments.js';

/** Shared local-file actions for message bubbles and artifact cards. */
export function FileMenuItems({
  path,
  onAddFile,
  onDismiss,
  onError,
}: {
  path: string;
  onAddFile?: ((path: string) => void) | undefined;
  onDismiss(): void;
  onError(message: string): void;
}) {
  if (typeof window === 'undefined' || !window.webkit?.messageHandlers?.hh) return null;
  return (
    <>
      {(
        [
          [t('desktop.files.open'), 'openLocalFile'],
          [t('desktop.files.openFolder'), 'revealLocalFile'],
        ] as const
      ).map(([label, method]) => (
        <button
          key={method}
          type="button"
          role="menuitem"
          onClick={() => {
            void attachmentRequest(method, { path }).catch(() =>
              onError(t('desktop.files.openFailed')),
            );
            onDismiss();
          }}
        >
          {label}
        </button>
      ))}
      {onAddFile && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onAddFile(path);
            onDismiss();
          }}
        >
          {t('desktop.files.addToChat')}
        </button>
      )}
    </>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react/button';
import type { DirectAccessStatusView } from '@hi-harness/contracts';
import QRCode from 'qrcode';
import { t } from '../../i18n/locale.js';
import { FeedbackToast } from '../../ui/result-toast.js';

function downloadUrl(endpoint: string, path: string) {
  if (!path?.startsWith('/') || path.startsWith('//') || path.includes('\\')) return;
  try {
    const url = new URL(path, endpoint);
    if (url.protocol === 'https:' && url.origin === endpoint && url.pathname === path) {
      return url.href;
    }
  } catch {
    return;
  }
}

function RootCertificateCode({ url }: { url: string }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(url, { width: 480, margin: 4, errorCorrectionLevel: 'M' }).then(
      (value) => {
        if (active) setImage(value);
      },
      () => {
        if (active) setImage('');
      },
    );
    return () => {
      active = false;
    };
  }, [url]);

  if (image === '')
    return <FeedbackToast tone="danger">{t('settings.devices.root.qrFailed')}</FeedbackToast>;
  return (
    <div className="multi-device-root-code" aria-busy={!image}>
      {image && <img src={image} alt={t('settings.devices.root.qrAlt')} />}
    </div>
  );
}

export function SelfSignedRoot({
  root,
  endpoint,
  copy,
}: {
  root: NonNullable<DirectAccessStatusView['selfSignedRoot']>;
  endpoint: string;
  copy(value: string, message: string): void;
}) {
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (open) section.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  const url = downloadUrl(endpoint, root.downloadPath);
  if (!url || !root.name?.trim() || !root.fingerprintSha256?.trim()) return null;
  return (
    <details
      ref={section}
      className="multi-device-root"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t('settings.devices.root.install')}</summary>
      {open && (
        <div className="multi-device-root-content">
          <p className="settings-form-description">{t('settings.devices.root.scan')}</p>
          <div className="multi-device-qr-body">
            <RootCertificateCode key={url} url={url} />
            <div className="multi-device-qr-info">
              <strong className="settings-form-label">{root.name}</strong>
              <span className="settings-form-description">
                {t('settings.devices.root.fingerprint')}
              </span>
              <code className="multi-device-mono">{root.fingerprintSha256}</code>
              <span className="settings-form-description">{url}</span>
              <Button
                variant="secondary"
                size="sm"
                className="pill"
                onPress={() => copy(url, t('settings.devices.root.copied'))}
              >
                {t('settings.devices.root.copy')}
              </Button>
            </div>
          </div>
          <p className="multi-device-root-warning">{t('settings.devices.root.warning')}</p>
          <ol className="settings-form-description">
            <li>{t('settings.devices.root.verify')}</li>
            <li>{t('settings.devices.root.trust')}</li>
            <li>{t('settings.devices.root.pair')}</li>
          </ol>
        </div>
      )}
    </details>
  );
}

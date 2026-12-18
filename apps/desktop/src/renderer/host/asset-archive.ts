import { desktopIdentity } from './account-client.js';
export async function transferArchive(
  kind: 'pet' | 'theme',
  path: string,
  body?: Uint8Array<ArrayBuffer> | string,
  expected?: string,
) {
  const native = window.webkit?.messageHandlers?.hh;
  const response = await fetch((native ? 'hh://app' : '') + '/hh-' + kind + '-archive/' + path, {
    method: 'POST',
    headers: {
      'content-type': typeof body === 'string' ? 'application/json' : 'application/zip',
      'x-hh-identity': desktopIdentity() ?? '',
      ...(expected === undefined
        ? {}
        : {
            [kind === 'pet' ? 'x-hh-pet-expected-digest' : 'x-hh-asset-expected-digest']: expected,
          }),
    },
    ...(body === undefined ? {} : { body }),
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const error = await response.json();
    if (['unauthenticated', 'identity_changed'].includes(error.error))
      window.dispatchEvent(new Event('hh-session-expired'));
    throw new Error(error.error || 'gateway_http_' + response.status);
  }
  return response;
}

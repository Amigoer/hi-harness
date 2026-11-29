import { petAssetsMaxBytes, petZipMaxBytes } from '@hh/contracts';
import { createHash } from 'node:crypto';

const cookieName = 'hh_desktop_session';
const loginCookieName = 'hh_desktop_login';
const revision = (identity) => createHash('sha256').update(JSON.stringify(identity)).digest('hex');
const error = (code, status = 400) => Object.assign(new Error(code), { status });

/** Browser-development transport. HttpOnly cookies hold credentials; page responses never do. */
export function desktopAccounts(connection, connectionFile) {
  const serviceId = revision([connectionFile, connection.url]);
  let active = true;
  const retired = new Set();
  const initial = {
    token: connection.token,
    agentId: connection.agentId ?? 'default',
    local: true,
  };
  function selected(request) {
    const cookie = request.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookieName + '='));
    if (!cookie) return initial;
    try {
      const value = JSON.parse(
        Buffer.from(cookie.slice(cookieName.length + 1), 'base64url').toString(),
      );
      if (value === null) return null;
      if (
        value.local === true &&
        typeof value.agentId === 'string' &&
        /^[A-Za-z0-9_.:-]{1,160}$/.test(value.agentId)
      )
        return { ...initial, agentId: value.agentId };
      if (
        typeof value.token !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(value.token) ||
        typeof value.agentId !== 'string' ||
        !/^[A-Za-z0-9_.:-]{1,160}$/.test(value.agentId)
      )
        return null;
      return { token: value.token, agentId: value.agentId, local: false };
    } catch {
      return null;
    }
  }
  async function upstream(identity, path, method = 'GET', body) {
    const response = await fetch(new URL(path, connection.url), {
      method,
      headers: {
        'content-type': 'application/json',
        ...(identity
          ? { authorization: 'Bearer ' + identity.token, 'x-agent-id': identity.agentId }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(
        method === 'POST' && path.endsWith('/reconnect') ? 600_000 : 120_000,
      ),
    });
    const value = await response.json();
    if (!response.ok)
      throw error(
        typeof value.error === 'string'
          ? value.error
          : (value.error?.code ?? 'service_unavailable'),
        response.status,
      );
    return value;
  }
  return {
    resolve(request) {
      if (!active) throw error('unavailable', 503);
      const identity = selected(request);
      const expected =
        new URL(request.url, 'http://localhost').searchParams.get('identity') ??
        request.headers['x-hh-identity'];
      if (!identity) throw error('unauthenticated', 401);
      if (expected !== revision(identity)) throw error('identity_changed', 409);
      return { ...connection, token: identity.token, agentId: identity.agentId };
    },
    deactivate() {
      active = false;
    },
    plugin(onChange) {
      return {
        name: 'hh-desktop-accounts',
        configureServer(server) {
          server.middlewares.use(async (request, response, next) => {
            const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
            const path = new URL(request.url, origin).pathname;
            if (
              !path.startsWith('/hh-account/') &&
              !path.startsWith('/hh-api/') &&
              !path.startsWith('/hh-plugins/') &&
              !path.startsWith('/hh-pets/') &&
              !path.startsWith('/hh-pet-archive/')
            )
              return next();
            const send = (status, value) => {
              response.writeHead(status, {
                'content-type': 'application/json',
                'cache-control': 'no-store',
              });
              response.end(JSON.stringify(value));
            };
            try {
              if (!active) throw error('unavailable', 503);
              if (
                (request.headers.origin && request.headers.origin !== origin) ||
                request.headers.host !== new URL(origin).host
              )
                throw error('forbidden', 403);
              if (!['GET', 'POST'].includes(request.method)) throw error('invalid_request');
              if (path.startsWith('/hh-pet-archive/')) {
                const action = path.slice('/hh-pet-archive/'.length);
                const exporting = /^[a-z][a-z0-9-]{0,63}\/export$/.test(action);
                if (
                  request.method !== 'POST' ||
                  (action !== 'inspect' && action !== 'import' && !exporting)
                )
                  throw error('invalid_request');
                const identity = selected(request);
                if (!identity) throw error('unauthenticated', 401);
                const previous = revision(identity);
                if (request.headers['x-hh-identity'] !== previous || retired.has(previous))
                  throw error('identity_changed', 409);
                const type = exporting ? 'application/json' : 'application/zip';
                if (request.headers['content-type'] !== type) throw error('invalid_request');
                const maxBytes = exporting ? 128 * 1024 : petZipMaxBytes;
                const chunks = [];
                let size = 0;
                for await (const chunk of request.iterator({ destroyOnReturn: false })) {
                  size += chunk.length;
                  if (size > maxBytes) throw error('too_large', 413);
                  chunks.push(chunk);
                }
                const digest = request.headers['x-hh-pet-expected-digest'];
                const result = await fetch(new URL('/v1/pets/archive/' + action, connection.url), {
                  method: 'POST',
                  headers: {
                    'content-type': type,
                    authorization: 'Bearer ' + identity.token,
                    'x-agent-id': identity.agentId,
                    ...(typeof digest === 'string' ? { 'x-hh-pet-expected-digest': digest } : {}),
                  },
                  body: Buffer.concat(chunks, size),
                  redirect: 'error',
                  signal: AbortSignal.timeout(120_000),
                });
                const bytes = Buffer.from(await result.arrayBuffer());
                if (retired.has(previous) || !active) throw error('identity_changed', 409);
                response.writeHead(result.status, {
                  'content-type': result.headers.get('content-type') ?? 'application/octet-stream',
                  'cache-control': 'no-store',
                  'x-content-type-options': 'nosniff',
                });
                response.end(bytes);
                return;
              }
              let body;
              if (request.method === 'POST') {
                if (!request.headers['content-type']?.startsWith('application/json'))
                  throw error('invalid_request');
                const chunks = [];
                let length = 0;
                for await (const chunk of request) {
                  length += chunk.length;
                  if (length > 128 * 1024) throw error('too_large', 413);
                  chunks.push(chunk);
                }
                try {
                  body = JSON.parse(Buffer.concat(chunks).toString());
                } catch {
                  throw error('invalid_request');
                }
              }
              const identity = selected(request);
              const previous = identity && revision(identity);
              if (path.startsWith('/hh-plugins/') || path.startsWith('/hh-pets/')) {
                const pet = path.startsWith('/hh-pets/');
                if (request.method !== 'GET' || !identity) throw error('unauthenticated', 401);
                const match = pet
                  ? /^\/hh-pets\/([a-f0-9]{64})\/([a-z][a-z0-9-]{0,63})\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})\/([a-f0-9]{64})\/([A-Za-z0-9_/-]+\.(?:png|svg|gif))$/.exec(
                      request.url,
                    )
                  : /^\/hh-plugins\/([a-f0-9]{64})\/([a-z][a-z0-9-]{0,63})\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})\/([a-f0-9-]{36})\/([A-Za-z0-9_./-]+)$/.exec(
                      request.url,
                    );
                if (
                  !match ||
                  match[5].split('/').some((part) => !part || part === '.' || part === '..')
                )
                  throw error('invalid_request');
                if (match[1] !== previous || retired.has(previous))
                  throw error('identity_changed', 409);
                const target =
                  (pet ? '/v1/pets/' : '/v1/plugins/') +
                  match[2] +
                  '/assets/' +
                  match[3] +
                  '/' +
                  match[4] +
                  '/' +
                  match[5];
                const asset = await fetch(new URL(target, connection.url), {
                  headers: {
                    authorization: 'Bearer ' + identity.token,
                    'x-agent-id': identity.agentId,
                  },
                  redirect: 'error',
                  signal: AbortSignal.timeout(30_000),
                });
                if (!asset.ok) {
                  await asset.body?.cancel();
                  throw error('plugin_asset_unavailable', asset.status);
                }
                const bytes = Buffer.from(await asset.arrayBuffer());
                if (retired.has(previous)) throw error('identity_changed', 409);
                if (bytes.length > (pet ? petAssetsMaxBytes : 8 * 1024 * 1024))
                  throw error('too_large', 413);
                response.writeHead(200, {
                  'content-type': asset.headers.get('content-type'),
                  ...(pet ? { 'content-security-policy': "sandbox; default-src 'none'" } : {}),
                  'content-length': bytes.length,
                  'cache-control': 'no-store',
                  'x-content-type-options': 'nosniff',
                });
                response.end(bytes);
                return;
              }
              if (path.startsWith('/hh-api/')) {
                const target = request.url.slice('/hh-api'.length);
                const memoryRoute =
                  /^\/v1\/(?:memory-store\/(?:status|graph\/(?:retry|settings))|memories(?:\/(?:graph|list)|\/[A-Za-z0-9][A-Za-z0-9._:%-]{0,383})?|chat\/memory-documents(?:\/generation-config|\/similar\?[^#]+|\?[^#]+|\/[A-Za-z0-9._:%-]+(?:\/(?:update|delete))?)?)$/.test(
                    target,
                  );
                if (
                  !memoryRoute &&
                  !/^\/v1\/(outputs\/(?:settings|review-models)|debug\/traces|pets(?:\?petApiVersion=1|\/[a-z][a-z0-9-]{0,63}\/delete)|diagnostics\/export|plugins(?:\/catalog|\/ui\?platform=desktop&uiApiVersion=1|\/[a-z][a-z0-9-]{0,63}\/(?:config|enable|disable|ideas\/[a-z][a-z0-9-]{0,63}\/(?:start|status)|http(?:\/[a-zA-Z0-9_-]+)+))?|agents(?:\/[a-zA-Z0-9_-]+\/name)?|me|connections(?:\/catalog|\/[a-zA-Z0-9_-]+\/(start|disconnect|revoke))|authorization\/[a-zA-Z0-9_-]+|tasks\/counts|goals-tasks\/version|goal-updates(?:\?cursor=[a-zA-Z0-9_-]+)?|decision-settings(?:\/(providers|test))?|background-budget|model-usage\?startDate=\d{4}-\d{2}-\d{2}&endDate=\d{4}-\d{2}-\d{2}&utcOffsetMinutes=-?\d{1,3}(?:&source=(?:user|background|unknown))?|model-configurations(?:\/(?:discover-gpt|import-gpt|[a-f0-9-]{36}\/delete))?|model-providers(?:\/[a-z][a-z0-9-]{0,63}\/models)?|runtime-profiles(?:\/[a-zA-Z0-9_-]+\/(?:models|sidechat-permission)|\?kind=(?:codex|openclaw|opencode|claude-code))?|computer-use\/apps(?:\/[a-f0-9]{64}\/revoke)?|conversations\/storage-version|conversations\/[a-zA-Z0-9_-]+\/artifacts(?:\/[a-f0-9-]{36}\/preview)?|chat\/sidechats|chat\/history-sources|chat\/history-sessions\/create|chat\/references(?:\/(list|prepare|[a-f0-9]{64}))?|chat\/memory\/(agent|user)|schedules(?:\?limit=100(?:&cursor=[a-zA-Z0-9%_.~-]+)?(?:&goalId=[a-zA-Z0-9_-]+)?)?|tasks(?:\/[a-zA-Z0-9_-]+(?:\/(?:complete|confirm|state))?|\?limit=(?:[1-9][0-9]?|100)(?:&worker=(?:human|agent))?(?:&state=(?:open|in_progress|done|closed|awaiting_confirmation))?(?:&cursor=[a-zA-Z0-9%_.~-]+)?)|goals(?:\/[a-zA-Z0-9_-]+(?:\/(tasks|progress|conversation|state|rules))?)?(?:\?limit=(?:[1-9][0-9]?|100)(?:&cursor=[a-zA-Z0-9%_.~-]+)?)?|events\/batches\/[a-zA-Z0-9_-]+|chat\/conversations(?:\/[a-zA-Z0-9_-]+(?:\/(messages|steer|card-response|interrupt|reconcile|runtime|approvals|runs\/[a-zA-Z0-9_-]+)|\?limit=[1-9][0-9]{0,5})?)?)$/.test(
                    target,
                  )
                )
                  throw error('forbidden', 403);
                thisIdentity();
                const value = await upstream(identity, target, request.method, body);
                if (retired.has(previous)) throw error('identity_changed', 409);
                send(200, value);
                return;
              }
              function thisIdentity() {
                if (!identity) throw error('unauthenticated', 401);
                if (request.headers['x-hh-identity'] !== previous)
                  throw error('identity_changed', 409);
              }
              const action = path.slice('/hh-account/'.length);
              if (action === 'providers' && request.method === 'GET') {
                send(200, await upstream(null, '/v1/auth/providers'));
                return;
              }
              if (action === 'session' && request.method === 'GET') {
                if (!identity) {
                  send(200, { session: null, revision: null });
                  return;
                }
                try {
                  const session = await upstream(identity, '/v1/auth/session?verifyProvider=1');
                  send(200, { session, revision: previous, serviceId });
                } catch (failure) {
                  if (failure.status !== 401) throw failure;
                  if (retired.has(previous)) throw error('identity_changed', 409);
                  response.setHeader('Set-Cookie', cookie(null));
                  send(200, { session: null, revision: null });
                }
                return;
              }
              if (request.method !== 'POST') throw error('invalid_request');
              if (action === 'updateProfile') {
                thisIdentity();
                const profile = await upstream(identity, '/v1/auth/profile', 'POST', body);
                if (retired.has(previous)) throw error('identity_changed', 409);
                send(200, profile);
                return;
              }
              let nextIdentity;
              if (action === 'externalStart') {
                const flow = await upstream(null, '/v1/auth/external/start', 'POST', body);
                response.setHeader(
                  'Set-Cookie',
                  loginCookie({ flowId: flow.flowId, secret: flow.secret }),
                );
                send(200, { authorizationUrl: flow.authorizationUrl });
                return;
              } else if (action === 'externalComplete') {
                const saved = request.headers.cookie
                  ?.split(';')
                  .map((part) => part.trim())
                  .find((part) => part.startsWith(loginCookieName + '='));
                if (!saved) throw error('unauthenticated', 401);
                let proof;
                try {
                  proof = JSON.parse(
                    Buffer.from(saved.slice(loginCookieName.length + 1), 'base64url').toString(),
                  );
                } catch {
                  throw error('invalid_request');
                }
                const login = await upstream(null, '/v1/auth/external/complete', 'POST', proof);
                if (login.status === 'pending') {
                  send(200, login);
                  return;
                }
                nextIdentity = { token: login.token, agentId: login.agent.agentId, local: false };
              } else if (action === 'login' || action === 'register') {
                const login = await upstream(null, '/v1/auth/' + action, 'POST', body);
                nextIdentity = { token: login.token, agentId: login.agent.agentId, local: false };
              } else if (action === 'changePassword') {
                thisIdentity();
                const login = await upstream(identity, '/v1/auth/password', 'POST', body);
                if (retired.has(previous)) throw error('identity_changed', 409);
                nextIdentity = { token: login.token, agentId: identity.agentId, local: false };
              } else if (action === 'logout') {
                thisIdentity();
                if (!identity.local) await upstream(identity, '/v1/auth/logout', 'POST', {});
                nextIdentity = null;
              } else if (action === 'local') nextIdentity = initial;
              else if (action === 'selectAgent') {
                thisIdentity();
                if (
                  typeof body?.agentId !== 'string' ||
                  !/^[A-Za-z0-9_.:-]{1,160}$/.test(body.agentId)
                )
                  throw error('invalid_request');
                nextIdentity = { ...identity, agentId: body.agentId };
                await upstream(nextIdentity, '/v1/auth/session');
              } else throw error('invalid_request');
              if (previous) retired.add(previous);
              if (nextIdentity) retired.delete(revision(nextIdentity));
              response.setHeader(
                'Set-Cookie',
                action === 'externalComplete'
                  ? [cookie(nextIdentity), loginCookie(null)]
                  : cookie(nextIdentity),
              );
              onChange();
              send(200, action === 'externalComplete' ? { status: 'ready' } : { ok: true });
            } catch (failure) {
              send(failure.status ?? 503, {
                error: failure.status ? failure.message : 'service_unavailable',
              });
            }
          });
        },
      };
    },
  };
}
function loginCookie(value) {
  return `${loginCookieName}=${Buffer.from(JSON.stringify(value)).toString('base64url')}; HttpOnly; SameSite=Strict; Path=/hh-account/; Max-Age=${value ? 300 : 0}`;
}
function cookie(identity) {
  // Configured credentials remain on the server; only an explicit selection marker is needed.
  const value = identity?.local ? { local: true, agentId: identity.agentId } : identity;
  return `${cookieName}=${Buffer.from(JSON.stringify(value)).toString('base64url')}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`;
}

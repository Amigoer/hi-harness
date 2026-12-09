import type {
  BrowserHostServices,
  LocalBrowserContribution,
  RuntimeServiceDependencies,
} from '@hh/runtime-service';
import { fileModifiedAt } from '@hh/fs';
import { join } from 'node:path';
import { ApplicationError } from '@hh/contracts';

type BrowserConnection = ReturnType<LocalBrowserContribution['open']>;
// Match the extension's native request budget, including loading the local backend.
const browserRequestTimeoutMs = 35_000;

async function waitForBrowser<T>(signal: AbortSignal, operation: () => T | Promise<T>): Promise<T> {
  if (signal.aborted) throw new ApplicationError('unavailable', 'Browser connection unavailable');
  let stop!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new ApplicationError('unavailable', 'Browser connection unavailable'));
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([operation(), stopped]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Load this distribution's optional package independently of the Runtime's tool catalog. */
export function openBrowserConnection(
  root: string,
  ports: BrowserHostServices,
  load: () => Promise<
    typeof import('@hh/plugin-hi-harness-chrome/local').localChromeConnection
  > = async () => (await import('@hh/plugin-hi-harness-chrome/local')).localChromeConnection,
): BrowserConnection {
  let backend: BrowserConnection | undefined;
  let loading: Promise<BrowserConnection | undefined> | undefined;
  const pairingFile = join(root, 'browser', 'hi-harness-chrome.json');
  const shutdown = new AbortController();
  function open() {
    if (shutdown.signal.aborted) return Promise.resolve(undefined);
    return (loading ??= load()
      .then((plugin) => {
        if (!shutdown.signal.aborted) backend = plugin.open(root, ports, pairingFile);
        return backend;
      })
      .catch((error) => {
        loading = undefined;
        ports.maintenanceError?.(error);
        return undefined;
      }));
  }
  // Gateway drains outstanding requests on shutdown. Release browser-only callers even
  // when an OS operation cannot be cancelled, without dispatching a delayed mutation.
  async function request<T>(run: (connection: BrowserConnection) => Promise<T>) {
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(browserRequestTimeoutMs)]);
    const connection = await waitForBrowser(signal, open);
    if (!connection || signal.aborted)
      throw new ApplicationError('unavailable', 'Browser connection unavailable');
    try {
      return await waitForBrowser(signal, () => run(connection));
    } catch (error) {
      if (signal.aborted)
        throw new ApplicationError(
          'unknown_outcome',
          'Browser operation interrupted; check its outcome before retrying',
        );
      throw error;
    }
  }
  return {
    paired(ctx) {
      if (shutdown.signal.aborted) return false;
      try {
        return backend?.paired(ctx) ?? false;
      } catch (error) {
        ports.maintenanceError?.(error);
        return false;
      }
    },
    invoke: (ctx, call) => request((connection) => connection.invoke(ctx, call)),
    async state(ctx) {
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(3000)]);
      const connection = await waitForBrowser(signal, open);
      return connection
        ? waitForBrowser(signal, () => connection.state(ctx))
        : { available: false, waiting: false, ready: false, connected: false };
    },
    issue: (...args) => request((connection) => connection.issue(...args)),
    revoke: (...args) => request((connection) => connection.revoke(...args)),
    async restore() {
      if ((await fileModifiedAt(pairingFile)) !== null) await (await open())?.restore();
    },
    async close() {
      shutdown.abort();
      if (backend) {
        const connection = backend;
        try {
          await waitForBrowser(AbortSignal.timeout(2000), () => connection.close());
        } catch (error) {
          ports.maintenanceError?.(error);
        }
      }
    },
  };
}

export const localBrowser: NonNullable<RuntimeServiceDependencies['localBrowser']> = {
  id: 'hi-harness-chrome',
  toolName: 'get_browser_state',
  open: openBrowserConnection,
};

export const configureBrowserPlugin: NonNullable<RuntimeServiceDependencies['configurePlugin']> = (
  registration,
  _root,
  services,
) => {
  if (registration.definition.manifest.id !== localBrowser.id) return registration;
  return {
    ...registration,
    definition: {
      ...registration.definition,
      async create(api) {
        // Other tools share this activation path. The reviewed catalog already holds
        // the browser schema; loading the optional backend belongs to the connection.
        const tool = registration.definition.tools?.find((t) => t.name === localBrowser.toolName);
        if (!tool) return;
        api.tools.register(
          tool,
          (call) => {
            const connection = services.browserConnection?.();
            if (!connection) throw new ApplicationError('forbidden', 'Pairing required');
            return connection.invoke(api.request, call);
          },
          async () => services.browserConnection?.()?.paired(api.request) ?? false,
        );
      },
    },
  };
};

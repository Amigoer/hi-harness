import type {
  BrowserHostServices,
  LocalBrowserContribution,
  RuntimeServiceDependencies,
} from '@hh/runtime-service';
import { fileModifiedAt } from '@hh/fs';
import { join } from 'node:path';
import { ApplicationError, type RequestContext, type Task } from '@hh/contracts';

type BrowserConnection = ReturnType<LocalBrowserContribution['open']>;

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
  let receipts:
    | Promise<typeof import('@hh/plugin-hi-harness-chrome/task-receipts') | undefined>
    | undefined;
  const pairingFile = join(root, 'browser', 'hi-harness-chrome.json');
  let saved: Promise<boolean> | undefined;
  let closed = false;
  function hasSavedPairing() {
    return (saved ??= fileModifiedAt(pairingFile).then((time) => time !== null));
  }
  function open() {
    if (closed) return Promise.resolve(undefined);
    return (loading ??= load()
      .then((plugin) => {
        if (!closed) backend = plugin.open(root, ports, pairingFile);
        return backend;
      })
      .catch((error) => {
        loading = undefined;
        ports.maintenanceError?.(error);
        return undefined;
      }));
  }
  async function requireBackend() {
    const connection = await open();
    if (!connection || closed)
      throw new ApplicationError('unavailable', 'Browser connection unavailable');
    return connection;
  }
  async function taskReceiptKey(ctx: RequestContext, task: Task) {
    if (closed) return;
    if (backend) return backend.taskReceiptKey(ctx, task);
    // A task may finish before the local browser module opens. Its durable source is
    // sufficient to deduplicate output; no browser or pairing restoration is needed.
    try {
      if (!(await hasSavedPairing()) || closed) return;
      // A broken installation should report the missing package once, even if many tasks finish.
      receipts ??= import('@hh/plugin-hi-harness-chrome/task-receipts').catch((error) => {
        ports.maintenanceError?.(error);
        return undefined;
      });
      const reader = await receipts;
      if (reader && !closed) return await reader.browserTaskReceiptKey(ports.storage, ctx, task);
    } catch (error) {
      ports.maintenanceError?.(error);
    }
  }
  return {
    paired: (ctx) => backend?.paired(ctx) ?? false,
    invoke: async (ctx, call) => (await requireBackend()).invoke(ctx, call),
    async state(ctx) {
      const connection = await open();
      return connection
        ? connection.state(ctx)
        : { available: false, waiting: false, ready: false, connected: false };
    },
    issue: async (...args) => (await requireBackend()).issue(...args),
    revoke: async (...args) => (await requireBackend()).revoke(...args),
    async restore() {
      if (await hasSavedPairing()) await (await open())?.restore();
    },
    taskReceiptKey,
    taskEdited(ctx, edit, outputs) {
      if (closed) return;
      if (backend) {
        backend.taskEdited(ctx, edit, outputs);
        return;
      }
      if (
        edit.origin.freshBackground ||
        edit.task.worker !== 'agent' ||
        !['done', 'awaiting_confirmation'].includes(edit.task.state)
      )
        return;
      void taskReceiptKey(ctx, edit.task)
        .then(async (key) => {
          if (key && !closed) {
            const connection = await open();
            if (!closed) connection?.taskEdited(ctx, edit, outputs);
          }
        })
        .catch((error) => ports.maintenanceError?.(error));
    },
    async close() {
      closed = true;
      await backend?.close();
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
        const { hiHarnessChromePlugin } = await import('@hh/plugin-hi-harness-chrome');
        return hiHarnessChromePlugin.create(api, services.browserConnection);
      },
    },
  };
};

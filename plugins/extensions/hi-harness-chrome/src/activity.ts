import {
  ApplicationError,
  ChannelError,
  type Event,
  type EventReceipt,
  type JsonValue,
  type RequestContext,
} from '@hh/contracts';
import { singleApplication, type ChannelPluginFactory } from '@hh/plugin-sdk';

const connectionId = 'chrome-activity';
export const browserActivityManifest = {
  id: connectionId,
  kind: 'channel',
  name: 'Browser activity',
  version: '1.0.0',
  description: 'Receives browsing recaps from the paired Chrome extension.',
  contractVersion: 1,
  implementation: 'implemented',
} as const;

export interface BrowserActivityChannel {
  connect(
    context: RequestContext,
    id: string,
    options: { expectedPluginId: string },
  ): Promise<unknown>;
  receive(context: RequestContext, id: string, input: JsonValue): Promise<readonly EventReceipt[]>;
}

// Only the native companion may submit a recap. Keep the admission in-process so
// a request to the generic channel endpoint cannot impersonate a paired browser.
const nativeRecaps = new WeakMap<object, { event: Event; signal: AbortSignal }>();

export async function publishBrowserActivity(
  channel: BrowserActivityChannel | undefined,
  context: RequestContext,
  event: Event,
  signal: AbortSignal,
) {
  if (!channel) throw new ApplicationError('unavailable', 'Browser activity channel unavailable');
  const admission = {};
  nativeRecaps.set(admission, { event, signal });
  try {
    signal.throwIfAborted();
    await channel.connect(context, connectionId, { expectedPluginId: browserActivityManifest.id });
    signal.throwIfAborted();
    const [receipt] = await channel.receive(context, connectionId, admission);
    return receipt!;
  } finally {
    nativeRecaps.delete(admission);
  }
}

export const browserActivityChannel: ChannelPluginFactory = {
  id: connectionId,
  configurationOptional: true,
  async configure() {
    return singleApplication({
      registration: {
        connectionId,
        plugin: {
          manifest: browserActivityManifest,
          async create(host) {
            return {
              capabilities: () => ({ ingress: ['device'], outbound: false, resumable: true }),
              async start() {},
              async stop() {},
              async receive(input) {
                const recap =
                  input && typeof input === 'object' ? nativeRecaps.get(input) : undefined;
                if (!recap) throw new ChannelError('invalid_input');
                recap.signal.throwIfAborted();
                return [await host.publish(recap.event)];
              },
              async deliver() {
                throw new ChannelError('unsupported');
              },
            };
          },
        },
      },
      async close() {},
    });
  },
};

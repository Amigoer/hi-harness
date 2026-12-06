import { createConnection, type Socket } from 'node:net';
import { once } from 'node:events';
import { launchingBrowser } from './browser-state.js';
import { extensionOrigin } from './identity.js';
import { instances, socketPath, forgetStopped } from './discovery.js';
import { decodedFrames, frames, writeFrame } from './wire.js';
import { z } from 'zod';
const request = z.object({
  id: z.string().max(100),
  op: z.string().max(30),
  instance: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  data: z.unknown().optional(),
  grant: z.string().max(200).optional(),
});
const allowed = new Set([
  'pair',
  'goals',
  'sidechats',
  'resumeSidechat',
  'sidechatModels',
  'selectSidechatModel',
  'watch',
  'stateChannel',
  'stateResult',
  'history',
  'uploadImage',
  'readImage',
  'fileLink',
  'actions',
  'taskReceipt',
  'stopSelection',
  'todo',
  'viewed',
  'send',
  'remember',
  'activity',
  'revoke',
]);
async function relay() {
  const live = new Set<Socket>();
  const launches = new Map<string, string>();
  let browser: ReturnType<typeof launchingBrowser> | undefined;
  let watch: Socket | undefined;
  let watchGeneration = 0;
  const emit = (v: unknown) => writeFrame(process.stdout, v);
  async function run(raw: unknown, uploadBody?: Buffer) {
    const parsed = request.safeParse(raw);
    if (!parsed.success) return;
    const req = parsed.data;
    const generation = req.op === 'watch' ? ++watchGeneration : watchGeneration;
    if (req.op === 'watch' || req.op === 'unwatch') {
      watch?.destroy();
      watch = undefined;
    }
    if (req.op === 'unwatch') {
      watchGeneration++;
      await emit({ id: req.id, ok: true });
      return;
    }
    async function open(entry: { id: string; launch: string }) {
      const sock = createConnection(socketPath(entry.launch));
      live.add(sock);
      sock.once('close', () => live.delete(sock));
      sock.on('error', () => {});
      sock.setTimeout(2500, () => sock.destroy(Error('offline')));
      try {
        await once(sock, 'connect');
        const stream = frames(sock);
        await writeFrame(sock, { op: 'hello', launch: entry.launch });
        const first = await stream.next();
        const hello = z
          .object({
            id: z.literal(entry.id),
            launch: z.literal(entry.launch),
            peers: z.array(
              z.object({
                scope: z.string(),
                account: z.string(),
                agent: z.string(),
                label: z.string(),
                language: z.string(),
              }),
            ),
          })
          .parse(first.value);
        launches.set(entry.id, entry.launch);
        return { sock, stream, hello };
      } catch (e) {
        sock.destroy();
        throw e;
      }
    }
    try {
      if (req.op === 'discover') {
        const entries = await instances();
        launches.clear();
        const lists = await Promise.all(
          entries.map(async (entry) => {
            try {
              const { sock, hello } = await open(entry);
              sock.destroy();
              return hello.peers.map((p) => ({ ...p, instance: entry.id }));
            } catch (e) {
              if (['ENOENT', 'ECONNREFUSED'].includes((e as NodeJS.ErrnoException).code ?? ''))
                await forgetStopped(entry);
              return [];
            }
          }),
        );
        await emit({ id: req.id, ok: true, data: lists.flat() });
        return;
      }
      if (!allowed.has(req.op) || !req.instance) throw Error('invalid_request');
      let link: Awaited<ReturnType<typeof open>> | undefined;
      const cached = launches.get(req.instance);
      if (cached) {
        try {
          link = await open({ id: req.instance, launch: cached });
        } catch {
          if (launches.get(req.instance) === cached) launches.delete(req.instance);
        }
      }
      if (!link) {
        for (const entry of await instances()) {
          if (entry.id !== req.instance || entry.launch === cached) continue;
          try {
            link = await open(entry);
            break;
          } catch {
            /* A stopped runtime may have left a discovery entry. */
          }
        }
      }
      if (!link) throw Error('offline');
      const { sock, stream } = link;
      try {
        if (req.op === 'watch') {
          if (generation !== watchGeneration) return;
          watch = sock;
        }
        sock.setTimeout(30_000);
        const needsBrowser =
          req.op === 'stateChannel' ||
          ((req.op === 'send' || req.op === 'remember') &&
            req.data &&
            typeof req.data === 'object' &&
            ('tab' in req.data || 'passage' in req.data));
        if (needsBrowser) browser ??= launchingBrowser();
        await writeFrame(
          sock,
          browser && needsBrowser ? { ...req, browser: await browser } : req,
          true,
          // Only forward the original upload when schema validation stripped no fields.
          uploadBody && Object.keys(raw as object).length === Object.keys(req).length
            ? uploadBody
            : undefined,
        );
        for await (const rawReply of stream) {
          const reply = z
            .object({
              id: z.literal(req.id),
              ok: z.boolean().optional(),
              code: z.string().optional(),
              data: z.unknown().optional(),
              update: z.boolean().optional(),
            })
            .parse(rawReply);
          if (req.op === 'watch' && generation !== watchGeneration) return;
          await emit(reply);
          if (!reply.update || reply.ok === false) return;
          sock.setTimeout(0);
        }
        if (req.op !== 'watch' || generation === watchGeneration) throw Error('offline');
      } finally {
        sock.destroy();
      }
    } catch (e) {
      if (req.op !== 'watch' || generation === watchGeneration)
        await emit({
          id: req.id,
          ok: false,
          code:
            e instanceof Error && e.message === 'invalid_request' ? 'invalid_request' : 'offline',
        });
    }
  }
  const pending = new Set<Promise<void>>();
  try {
    for await (const { value, uploadBody } of decodedFrames(process.stdin, true, true)) {
      if (pending.size >= 24) throw Error('too_many_requests');
      const task = run(value, uploadBody);
      pending.add(task);
      void task.finally(() => pending.delete(task)).catch(() => {});
    }
  } finally {
    watchGeneration++;
    for (const sock of live) sock.destroy();
    await Promise.allSettled(pending);
  }
}
if (process.argv[2] === extensionOrigin)
  void relay().catch(() => {
    process.exitCode = 1;
  });
else process.exitCode = 1;

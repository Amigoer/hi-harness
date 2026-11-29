import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '@hh/observability';
import { prepareAgentWorkspace } from '@hh/fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

// Keep the deadline outside the Runtime: synchronous SQLite/plugin work can block its event loop.
const shutdownMs = 10_000;
const databaseWaitMs = 12_000;
export const databaseBusyExitCode = 75;
export const codexRestartExitCode = 76;
export const embeddingRestartExitCode = 77;

export type DesktopMonitorWorker = URL | { entry: URL; signalsReady: true };
export async function superviseRuntime(
  args: string[],
  monitoringWorker?: DesktopMonitorWorker,
): Promise<number> {
  const log = createLogger('desktop-supervisor');
  const installed = args.length >= 4 && ['serve-worker', 'serve-setup-worker'].includes(args[1]!);
  let reports: string | undefined;
  if (installed) {
    process.umask(0o077);
    try {
      reports = join(args[2]!, 'monitoring', 'node-reports');
      await prepareAgentWorkspace(reports);
    } catch {
      reports = undefined;
      log.warn('monitoring.crash_directory_unavailable');
    }
  }
  const monitor = installed
    ? fork(
        (monitoringWorker instanceof URL ? monitoringWorker : monitoringWorker?.entry) ??
          new URL('./monitoring-worker.js', import.meta.url),
        [args[2]!, args[3]!, String(process.ppid)],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
      )
    : undefined;
  // Node 会缓存尚无监听器的 IPC 消息。内置监控器安装好收尾监听后才可断开。
  const monitorReady =
    monitor && !(monitoringWorker instanceof URL)
      ? new Promise<void>((resolve) => {
          monitor.on('message', (value: unknown) => {
            if (
              value &&
              typeof value === 'object' &&
              'type' in value &&
              value.type === 'hh.monitoring.ready'
            )
              resolve();
          });
        })
      : Promise.resolve();
  let pendingMonitor = 0;
  const report = (message: unknown, control = false) => {
    if (!monitor?.connected || (!control && pendingMonitor >= 8)) return;
    pendingMonitor++;
    try {
      monitor.send(message as import('node:child_process').Serializable, () => {
        pendingMonitor--;
      });
    } catch {
      pendingMonitor--;
    }
  };
  monitor?.on('error', () => {
    /* Optional telemetry never owns Runtime availability. */
  });
  let child: ReturnType<typeof spawn> | undefined;
  let stopping = false;
  let forced = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const killGroup = (pid: number) => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log.info('runtime.shutdown_requested');
    child?.stdin?.end();
    deadline = setTimeout(() => {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        forced = true;
        log.error('runtime.shutdown_forced', { timeoutMs: shutdownMs });
        killGroup(child.pid);
      }
    }, shutdownMs);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.stdin.once('end', stop);
  const forward = (data: Buffer | string) => {
    if (!stopping) child?.stdin?.write(data, () => {});
  };
  // 原生账号切换直接通知采集进程，即使 Runtime 正在重启也能撤销旧会话。
  const commands = installed
    ? createInterface({ input: process.stdin, crlfDelay: Infinity })
    : undefined;
  if (commands) {
    commands.on('line', (line) => {
      if (!line.startsWith('hh.diagnostic-session ')) {
        forward(line + '\n');
        return;
      }
      if (stopping || line.length > 8192) return;
      try {
        const { url, agentId, token } = JSON.parse(line.slice('hh.diagnostic-session '.length));
        report({ kind: 'diagnostic_session', url, agentId, token }, true);
      } catch {
        log.warn('monitoring.invalid_session_command');
      }
    });
  } else process.stdin.on('data', forward);
  process.stdin.resume();
  let expires = Date.now() + databaseWaitMs;
  const env = { ...process.env };
  try {
    while (!stopping) {
      const id = randomUUID();
      const startedAt = new Date().toISOString();
      const diagnosticFile = 'runtime-' + id + '.json';
      let stderrTail = '';
      let pendingLine = '';
      const remember = (line: string) => {
        if (line.includes('"event":"http.request"')) return;
        if (line.length > 16 * 1024) line = '[Oversized log line omitted]';
        stderrTail += line + '\n';
        if (stderrTail.length > 64 * 1024) {
          stderrTail = stderrTail.slice(-64 * 1024);
          stderrTail = stderrTail.slice(stderrTail.indexOf('\n') + 1);
        }
      };
      // A private process group contains only this Runtime and the native processes it launches.
      child = spawn(
        process.execPath,
        [
          ...(reports
            ? [
                '--report-on-fatalerror',
                '--report-uncaught-exception',
                '--report-exclude-env',
                '--report-exclude-network',
                '--report-compact',
                '--report-directory=' + reports,
                '--report-filename=' + diagnosticFile,
              ]
            : []),
          ...args,
        ],
        {
          env,
          detached: true,
          stdio: monitor ? ['pipe', 'inherit', 'pipe', 'ipc'] : ['pipe', 'inherit', 'inherit'],
        },
      );
      if (installed)
        log.info('desktop.startup_phase', {
          phase: 'worker_spawn',
          supervisorElapsedMs: Math.round(process.uptime() * 1000),
        });
      child.stderr?.on('data', (chunk: Buffer) => {
        process.stderr.write(chunk);
        pendingLine += chunk.toString('utf8');
        const lines = pendingLine.split('\n');
        pendingLine = lines.pop()!.slice(-128 * 1024);
        for (const line of lines) remember(line);
      });
      report(
        {
          kind: 'runtime_started',
          id,
          pid: child.pid,
          startedAt,
          diagnosticFile: reports ? diagnosticFile : undefined,
        },
        true,
      );
      const contextTimer = monitor
        ? setInterval(() => report({ kind: 'runtime_context', id, stderrTail }), 15_000)
        : undefined;
      child.on('message', (value: unknown) => {
        if (
          value &&
          typeof value === 'object' &&
          'type' in value &&
          value.type === 'hh.monitoring' &&
          'message' in value
        )
          report(
            value.message,
            value.message !== null &&
              typeof value.message === 'object' &&
              'kind' in value.message &&
              value.message.kind === 'diagnostic_service',
          );
      });
      const [code, signal] = (await once(child, 'exit')) as [number | null, string | null];
      clearInterval(contextTimer);
      if (child.pid) killGroup(child.pid);
      if (child.stderr && !child.stderr.readableEnded)
        await Promise.race([once(child.stderr, 'end'), delay(100)]);
      if (pendingLine) remember(pendingLine);
      const restarting =
        args[1] === 'serve-worker' &&
        (code === codexRestartExitCode || code === embeddingRestartExitCode);
      report(
        {
          kind: 'runtime_stopped',
          id,
          pid: child.pid,
          startedAt,
          endedAt: new Date().toISOString(),
          code,
          signal,
          expected: stopping || restarting || code === databaseBusyExitCode,
          diagnosticFile: reports ? diagnosticFile : undefined,
          stderrTail,
        },
        true,
      );
      child = undefined;
      if (stopping) return forced || restarting ? 0 : (code ?? 1);
      if (restarting) {
        if (code === codexRestartExitCode) {
          // The new worker must use the saved repair path even if startup discovered another CLI.
          delete env.HH_DESKTOP_DETECTED_CODEX;
        }
        expires = Date.now() + databaseWaitMs;
        log.info(
          code === codexRestartExitCode
            ? 'runtime.restarting_for_codex_update'
            : 'runtime.restarting_for_local_embedding',
        );
        continue;
      }
      // This code is emitted only when acquiring SQLite ownership, before recovery/dispatch.
      if (code !== databaseBusyExitCode || Date.now() >= expires) return signal ? 1 : (code ?? 1);
      log.info('runtime.waiting_for_database');
      await delay(100);
    }
    return 0;
  } finally {
    if (monitor && monitor.exitCode === null && monitor.signalCode === null) {
      const exited = once(monitor, 'exit');
      const deadline = delay(1500);
      await Promise.race([monitorReady, exited, deadline]);
      if (monitor.connected) monitor.disconnect();
      await Promise.race([exited, deadline]);
      if (monitor.exitCode === null && monitor.signalCode === null) monitor.kill('SIGTERM');
      await exited;
    }
    clearTimeout(deadline);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    process.stdin.off('end', stop);
    commands?.close();
    process.stdin.off('data', forward);
    process.stdin.destroy();
  }
}

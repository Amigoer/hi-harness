import { AcpSessionDriver, type AcpInitializeResult } from '@hi-harness/harness-adapter/driver-acp';
import type { Snapshot } from '@hi-harness/harness-adapter/driver';
import type { AntigravityOptions } from '@hi-harness/harness-driver-antigravity/contract';
export type { AntigravityOptions } from '@hi-harness/harness-driver-antigravity/contract';

function supportsAntigravitySteer(
  version: string | undefined,
  caps: AcpInitializeResult['agentCapabilities'] | undefined,
): boolean {
  const agyMeta = caps?._meta?.antigravity;
  if (typeof agyMeta?.steer === 'boolean') return agyMeta.steer;
  if (!agyMeta) return false;
  const match = version?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/);
  if (!match) return false;
  const [, major, minor, patch, prerelease] = match;
  if (Number(major) !== 1) return Number(major) > 1;
  return Number(minor) > 5 || (Number(minor) === 5 && (Number(patch) > 0 || !prerelease));
}

/** External Antigravity CLI (`agy acp`) over ACP stdio JSON-RPC + loopback HTTP MCP bridge. */
export class AntigravityDriver extends AcpSessionDriver {
  static readonly customModelProtocols = [] as const;

  constructor(options: AntigravityOptions) {
    super('antigravity', options, 'agy', 'Antigravity');
  }

  protected override buildStartArgs(context: { hasTools: boolean; modelId?: string }): string[] {
    const extra = this.options.commandArgs ?? [];
    const args = extra.includes('acp') ? [...extra] : ['acp', ...extra];
    if (context.hasTools && !args.includes('--process-per-session')) {
      args.push('--process-per-session');
    }
    return args;
  }

  protected override supportsCurrentRunSteer(
    version: string | undefined,
    capabilities: AcpInitializeResult['agentCapabilities'] | undefined,
  ): boolean {
    return supportsAntigravitySteer(version, capabilities);
  }

  protected override mapPermissionMode(permission: Snapshot['permission']): string {
    if (permission === 'auto') throw new Error('Antigravity supports ask or full permission');
    if (permission === 'full') return 'auto';
    return 'default';
  }
}

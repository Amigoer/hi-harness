import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Both slices come from the same official Node release, regardless of the build host.
export async function installUniversalNode(stage, output) {
  const version = process.version;
  const base = 'https://nodejs.org/dist/' + version;
  const curl = [
    '--fail',
    '--silent',
    '--show-error',
    '--location',
    '--proto',
    '=https',
    '--proto-redir',
    '=https',
    '--retry',
    '2',
    '--max-time',
    '300',
  ];
  const sums = execFileSync('/usr/bin/curl', [...curl, base + '/SHASUMS256.txt'], {
    encoding: 'utf8',
  });
  const slices = [];
  for (const arch of ['arm64', 'x64']) {
    const directory = 'node-' + version + '-darwin-' + arch;
    const name = directory + '.tar.gz';
    const archive = join(stage, name);
    const checksum = sums
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .find(([, file]) => file === name)?.[0];
    if (!checksum || !/^[a-f0-9]{64}$/.test(checksum))
      throw Error('Missing official checksum for ' + name);
    execFileSync('/usr/bin/curl', [...curl, '--output', archive, base + '/' + name]);
    if (
      createHash('sha256')
        .update(await readFile(archive))
        .digest('hex') !== checksum
    )
      throw Error('Invalid Node archive checksum: ' + name);
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', stage, directory + '/bin/node']);
    slices.push(join(stage, directory, 'bin/node'));
  }
  execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', output]);
}

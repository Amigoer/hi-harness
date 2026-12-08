import { execFile } from 'node:child_process';
import { delimiter, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

// Installer lifecycle scripts get the OS, network and certificate settings they need.
export function installEnvironment(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(path|pathext|systemroot|windir|comspec|tmpdir|temp|tmp|lang|lc_all|https?_proxy|all_proxy|no_proxy|ssl_cert_file|ssl_cert_dir|node_extra_ca_certs)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  env.HOME = home;
  if (process.platform === 'win32') {
    env.USERPROFILE = home;
    env.LOCALAPPDATA = home;
    env.APPDATA = home;
  }
  return env;
}

/** Finder launches the desktop without the tool directories set by interactive zsh. */
export async function macOSCodexPath(home: string, inherited: string) {
  const { stdout } = await promisify(execFile)(
    '/bin/zsh',
    ['-lic', String.raw`builtin printf '\0%s\0' "$PATH"`],
    {
      cwd: home,
      env: installEnvironment(home),
      timeout: 10_000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
    },
  );
  // Ignore startup banners and logout messages. Never import other shell variables.
  const [, path, end] = stdout.split('\0');
  if (!path || end === undefined) throw new Error('shell_path_missing');
  const directories = path.split(delimiter).filter(isAbsolute);
  return [...new Set([...inherited.split(delimiter), ...directories])].join(delimiter);
}

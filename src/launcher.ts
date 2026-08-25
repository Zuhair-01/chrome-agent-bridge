import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join } from 'node:path';

export function defaultChromePaths(): string[] {
  const p = platform();
  if (p === 'win32') {
    const candidates = [
      join(process.env['PROGRAMFILES'] ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'Google\\Chrome\\Application\\chrome.exe'),
      join(process.env['PROGRAMFILES'] ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
      join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ];
    return candidates;
  }
  if (p === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium', '/snap/bin/chromium'];
}

export function resolveChrome(explicit?: string): string | null {
  if (explicit && existsSync(explicit)) return explicit;
  for (const p of defaultChromePaths()) if (existsSync(p)) return p;
  return null;
}

export interface LaunchOptions {
  port?: number;
  headless?: boolean;
  profile?: string;
  chromePath?: string;
  url?: string;
}

export interface LaunchedProcess {
  pid: number;
  port: number;
  userDataDir: string;
}

/** Spawn Chrome with a dedicated automation user-data-dir and CDP port. */
export function launchChrome(opts: LaunchOptions = {}): LaunchedProcess {
  const port = opts.port ?? 9222;
  const exe = resolveChrome(opts.chromePath);
  if (!exe) throw new Error('No Chrome/Edge/Chromium executable found. Pass --chrome-path.');

  const safeName = (opts.profile ?? 'default').replace(/[^a-z0-9_-]/gi, '_');
  const userDataDir = opts.profile
    ? join(homedir(), '.cab', 'profiles', safeName)
    : join(tmpdir(), 'cab-profile-default');

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--restore-last-session=false',
  ];
  if (opts.headless) args.push('--headless=new', '--disable-gpu');
  if (opts.url) args.push(opts.url);

  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return { pid: child.pid!, port, userDataDir };
}

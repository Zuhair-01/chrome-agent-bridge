import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * CLI statefulness: every CLI invocation is a fresh process (agents call verbs
 * one at a time), so the active Chrome port + current tab live in a small
 * session file. Project-local file wins over global so multiple agent
 * workspaces can drive separate tabs simultaneously.
 */
export interface Session {
  port: number;
  pid?: number;
  targetId?: string;
}

export function localSessionPath(): string {
  return process.env['CAB_SESSION'] ?? '.cab-session.json';
}

export function globalSessionPath(): string {
  return join(homedir(), '.cab', 'session.json');
}

export function loadSession(): Session | null {
  for (const p of [localSessionPath(), globalSessionPath()]) {
    try {
      const s = JSON.parse(readFileSync(p, 'utf8')) as Session;
      if (typeof s.port === 'number') return s;
    } catch { /* try next */ }
  }
  return null;
}

export function saveLocalSession(s: Session): void {
  writeFileSync(localSessionPath(), JSON.stringify(s, null, 2));
}

export function saveGlobalSession(s: Session): void {
  mkdirSync(join(homedir(), '.cab'), { recursive: true });
  writeFileSync(globalSessionPath(), JSON.stringify(s, null, 2));
}

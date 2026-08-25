#!/usr/bin/env node
/**
 * cab — Chrome Agent Bridge CLI.
 *
 * Stateless-per-invocation verbs designed for LLM agents: every output is
 * compact text an agent can reason over, refs are stable per page, and the
 * active tab persists across invocations via a session file.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Browser, Tab } from './tab.js';
import { launchChrome } from './launcher.js';
import { loadSession, saveGlobalSession, saveLocalSession, type Session } from './session.js';

const [,, verb, ...rest] = process.argv;

// Hard watchdog: an agent must never hang on a stuck verb. Every command
// gets one bounded window; on expiry we report and exit non-zero.
const WATCHDOG_MS = Number(process.env['CAB_TIMEOUT'] ?? 45_000);
setTimeout(() => {
  console.error(`ERROR: cab ${verb ?? ''} timed out after ${WATCHDOG_MS / 1000}s — Chrome may be busy or the debug port stale. Retry once, then "cab launch".`);
  process.exit(2);
}, WATCHDOG_MS);
const args = rest.filter((a) => !a.startsWith('--'));
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const flagValue = (name: string): string | undefined => {
  const i = rest.indexOf('--' + name);
  return i >= 0 ? rest[i + 1] : undefined;
};

function out(s: unknown): void {
  console.log(typeof s === 'string' ? s : JSON.stringify(s, null, 2));
}

async function currentTab(): Promise<Tab> {
  const s = loadSession();
  if (!s) throw new Error('No active session. Run first: npx chrome-agent-bridge launch   (or: cab open <url>)');
  const browser = new Browser(s.port);
  if (s.targetId) {
    try {
      const targets = await browser.tabs();
      const mine = targets.find((t) => t.id === s.targetId);
      if (mine) {
        const tab = new Tab(s.port, mine, { record: true });
        await tab.settle(0, 1500);
        return tab;
      }
    } catch { /* fall through to current */ }
  }
  return browser.current();
}

function rememberSession(s: Session): void {
  saveLocalSession(s);
  saveGlobalSession(s);
}

async function main(): Promise<void> {
  switch (verb) {
    case 'launch': {
      const port = Number(flagValue('port') ?? 9222);
      const proc = launchChrome({ port, headless: flags.has('--headless'), url: args[0], profile: flagValue('profile'), chromePath: flagValue('chrome-path') });
      // Wait for the debug endpoint to come up.
      let up = false;
      for (let i = 0; i < 40; i++) {
        try { await fetch(`http://127.0.0.1:${port}/json/version`); up = true; break; } catch { await new Promise((r) => setTimeout(r, 250)); }
      }
      if (!up) throw new Error('Chrome launched but debug endpoint did not open in time');
      const b = new Browser(port);
      const tabs = await b.tabs();
      const session: Session = { port, pid: proc.pid, targetId: tabs[0]?.id };
      rememberSession(session);
      out(`Chrome running (pid ${proc.pid}, port ${port}, ${flags.has('--headless') ? 'headless' : 'headed'})\nActive tab: ${tabs[0] ? `${tabs[0].title} — ${tabs[0].url}` : '(none)'}`);
      break;
    }

    case 'open': {
      const s = loadSession();
      const port = Number(flagValue('port') ?? s?.port ?? 9222);
      const b = new Browser(port);
      const tab = await b.open(args[0]);
      rememberSession({ port, pid: s?.pid, targetId: tab.info.id });
      out(`Opened "${tab.info.title}" — ${tab.info.url}\nRun "cab tree" for clickable elements.`);
      break;
    }

    case 'tabs': {
      const s = loadSession();
      if (!s) throw new Error('No session. Run: cab launch');
      const list = await new Browser(s.port).tabs();
      out(list.map((t) => `${t.id === s.targetId ? '*' : ' '} ${t.id.slice(0, 8)}  ${t.title.slice(0, 60)}  ${t.url.slice(0, 80)}`).join('\n') || '(none)');
      break;
    }

    case 'switch': {
      const s = loadSession();
      if (!s) throw new Error('No session. Run: cab launch');
      const needle = args[0] ?? '';
      const list = await new Browser(s.port).tabs();
      const t = list.find((x) => x.id.startsWith(needle)) ?? list.find((x) => x.title.toLowerCase().includes(needle.toLowerCase()) || x.url.includes(needle));
      if (!t) throw new Error(`No tab matching "${needle}". Run: cab tabs`);
      rememberSession({ ...s, targetId: t.id });
      await new Tab(s.port, t).focus();
      out(`Switched to: ${t.title} — ${t.url}`);
      break;
    }

    case 'goto': {
      const tab = await currentTab();
      await tab.goto(args[0]);
      rememberCurrent(tab);
      out(`At ${tab.info.url}\nRun "cab tree" for clickable elements.`);
      break;
    }

    case 'tree': {
      const tab = await currentTab();
      out(await tab.tree());
      break;
    }

    case 'find': {
      const tab = await currentTab();
      out(await tab.find(rest.join(' ')));
      break;
    }

    case 'click': {
      const tab = await currentTab();
      const res = await tab.clickRef(args[0]);
      rememberCurrent(tab);
      out(res === `clicked ${args[0]}` ? `${res}\nPost-click state:\n${await tab.tree()}`.slice(0, 4000) : res);
      break;
    }

    case 'type': {
      const tab = await currentTab();
      const ref = args[0];
      const text = rest.slice(rest.indexOf(ref) + 1).join(' ');
      out(await tab.typeIntoRef(ref, text));
      break;
    }

    case 'press': {
      const tab = await currentTab();
      for (const key of rest.join(' ').split('+').map((k) => k.trim())) await tab.pressKey(key);
      out(`pressed ${rest.join(' ')}`);
      break;
    }

    case 'js': {
      const tab = await currentTab();
      out(String(await tab.eval(rest.join(' '))));
      break;
    }

    case 'read': {
      const tab = await currentTab();
      out(await tab.readText());
      break;
    }

    case 'see': {
      const tab = await currentTab();
      const dir = join(homedir(), '.cab', 'shots');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `cab-${Date.now()}.${flags.has('--jpeg') ? 'jpg' : 'png'}`);
      writeFileSync(file, await tab.screenshot(flags.has('--jpeg') ? 'jpeg' : 'png'));
      out(file);
      break;
    }

    case 'waitfor': {
      const tab = await currentTab();
      out(await tab.waitfor(args[0] ?? '', Number(flagValue('timeout') ?? 20)));
      break;
    }

    case 'net': {
      const tab = await currentTab();
      const rows = tab.recentNetwork(20);
      const filter = args[0];
      out(rows.filter((r) => !filter || r.includes(filter)).join('\n') || '(no requests captured yet)');
      break;
    }

    case 'console': {
      const tab = await currentTab();
      const msgs = tab.consoleMessages.slice(-30);
      out(msgs.join('\n') || '(no console messages captured yet)');
      break;
    }

    case 'scroll': {
      const tab = await currentTab();
      const amount = Number(args[0] ?? 600);
      await tab.scrollTo(400, amount);
      out(`scrolled ${amount > 0 ? 'down' : 'up'} by ${Math.abs(amount)}`);
      break;
    }

    case 'hover': {
      const tab = await currentTab();
      const boxJson = await tab.eval<string>(`(function(){ const rec=(window.__cabRefs||{})[${JSON.stringify(args[0])}]; if(!rec) return '{"error":"unknown ref"}'; const r=rec.el.getBoundingClientRect(); return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2}); })()`);
      const box = JSON.parse(boxJson) as { x: number; y: number; error?: string };
      if (box.error) out(box.error); else { await tab.hoverAt(box.x, box.y); out(`hovered ${args[0]}`); }
      break;
    }

    case 'close': {
      const tab = await currentTab();
      await tab.closeSelf();
      const s = loadSession();
      if (s && s.targetId === tab.info.id) rememberSession({ ...s, targetId: undefined });
      out('closed');
      break;
    }

    default: {
      out([
        'cab — Chrome Agent Bridge',
        '',
        'Setup:        cab launch [--headless] [--port 9222] [--profile name] [url]',
        'Tabs:         cab open <url>          open a new tab (becomes active)',
        '              cab tabs                list tabs (* = active)',
        '              cab switch <id|text>    switch active tab',
        '              cab close               close active tab',
        'Navigate:     cab goto <url>',
        'Inspect:      cab tree                interactive elements as refs',
        '              cab find "<text>"       natural-language element search',
        '              cab read                page text',
        'Act:          cab click <ref>         real mouse click on a ref',
        '              cab type <ref> <text>   click ref then type text',
        '              cab press Enter|Tab|Escape|ArrowDown...',
        '              cab hover <ref>         scroll <amount>',
        'Wait/Watch:   cab waitfor "<text>" [--timeout 20]',
        '              cab see                 screenshot -> saved path',
        'Debug:        cab js "<expression>"   evaluate JS in page',
        '              cab net [filter]        recent network requests',
        '              cab console             recent console messages',
      ].join('\n'));
    }
  }
}

function rememberCurrent(tab: Tab): void {
  const s = loadSession();
  if (s) rememberSession({ ...s, targetId: tab.info.id });
}

main()
  .then(() => {
    // The CDP websocket keeps the event loop alive; agents need the process
    // to return as soon as the verb's output is out.
    process.exit(0);
  })
  .catch((e: Error) => {
    console.error('ERROR: ' + e.message);
    process.exit(1);
  });

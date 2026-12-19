#!/usr/bin/env node
// Headless layout check runner.
//
// Starts the production Next server, opens a page in headless Chromium through
// the DevTools protocol (no Puppeteer needed), emulates 360/390/412px phone
// widths and evaluates lib/layoutCheck.mjs inside the page.
//
// Usage: node tools/run-layout-check.mjs [/dev/layout-check/storyboard] [360,390,412]
import {spawn, spawnSync} from 'node:child_process';
import {readFileSync, mkdirSync, rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = process.env.OPENCODE_TMP || '/data/data/com.termux/files/usr/tmp/opencode';
const route = process.argv[2] || '/dev/layout-check/storyboard';
const widths = String(process.argv[3] || '360,390,412').split(',').map(Number).filter(Boolean);
const HEADLESS = process.env.REMOTION_HEADLESS || 'chromium-browser';
const APP_PORT = 3300 + (process.pid % 500);
const CDP_PORT = 9400 + (process.pid % 400);
const PROFILE = path.join(TMP, 'layout-check-chrome-' + process.pid);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitFor(url, tries = 120) {
  return (async () => {
    for (let i = 0; i < tries; i++) {
      try { const r = await fetch(url); if (r.ok) return; } catch { /* retry */ }
      await sleep(500);
    }
    throw new Error('timed out waiting for ' + url);
  })();
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.id && this.pending.has(msg.id)) {
        const {resolve, reject} = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.events.get(msg.method) || [];
        this.events.set(msg.method, []);
        for (const fn of list) fn(msg.params);
      }
    });
  }
  open() { return new Promise((res, rej) => { this.ws.once('open', res); this.ws.once('error', rej); }); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.ws.send(JSON.stringify({id, method, params}));
    });
  }
  once(method) {
    return new Promise((resolve) => {
      const list = this.events.get(method) || [];
      list.push((params) => resolve(params));
      this.events.set(method, list);
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

async function main() {
  if (spawnSync(HEADLESS, ['--version'], {stdio: 'ignore'}).status !== 0) {
    console.log('SKIP layout check | ' + HEADLESS + ' is not installed');
    return;
  }
  mkdirSync(TMP, {recursive: true});
  mkdirSync(PROFILE, {recursive: true});
  const server = spawn('npx', process.env.LAYOUT_DEV ? ['next', 'dev', '-p', String(APP_PORT)] : ['next', 'start', '-p', String(APP_PORT)], {cwd: ROOT, stdio: 'ignore'});
  const chrome = spawn(HEADLESS, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
    '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank',
  ], {stdio: 'ignore'});
  let cdp = null;
  try {
    await waitFor(`http://127.0.0.1:${APP_PORT}/dev/layout-check/storyboard`);
    await waitFor(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('no chromium page target');
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const moduleSrc = readFileSync(path.join(ROOT, 'lib', 'layoutCheck.mjs'), 'utf8')
      .replace(/^export /gm, '');
    let problems = 0;
    for (const width of widths) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: true});
      const loaded = cdp.once('Page.loadEventFired');
      await cdp.send('Page.navigate', {url: `http://127.0.0.1:${APP_PORT}${route}`});
      await loaded;
      await sleep(1800); // hydration + effects
      const debug = process.env.DEBUG ? `
        const bad = [...document.querySelectorAll('button, a[href], select, input, textarea')].find((e) => { const r = e.getBoundingClientRect(); return (r.width && r.width < 40) || (r.height && r.height < 40); });
        const chain = [];
        for (let n = bad; n && chain.length < 8; n = n.parentElement) {
          const r = n.getBoundingClientRect();
          chain.push({tag: n.tagName, cls: String((n.className && n.className.baseVal !== undefined) ? n.className.baseVal : n.className || ''), w: Math.round(r.width), right: Math.round(r.right), style: n.getAttribute('style') || ''});
        }` : 'const chain = null;';
      const expr = `(() => { ${moduleSrc}\n${debug}\nreturn JSON.stringify({findings: runLayoutChecks(document, {route: ${JSON.stringify(route)}, width: ${width}}), width: ${width}, innerWidth: window.innerWidth, chain}); })()`;
      const res = await cdp.send('Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: true});
      const value = res.result?.value;
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      const findings = parsed?.findings || [];
      problems += findings.length;
      console.log(`\n=== ${route} @ ${width}px (innerWidth ${parsed?.innerWidth})`);
      if (parsed?.chain) console.log('debug chain:', JSON.stringify(parsed.chain, null, 2));
      if (!findings.length) console.log('PASS · no layout problems found');
      for (const f of findings.slice(0, 60)) console.log(`FAIL · ${f.selector} · ${f.problem}`);
      if (findings.length > 60) console.log(`… ${findings.length - 60} more`);
    }
    console.log(`\n${problems ? 'FAIL' : 'PASS'} · ${problems} problem${problems === 1 ? '' : 's'} total`);
    process.exitCode = problems ? 1 : 0;
  } finally {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
    try { server.kill('SIGKILL'); } catch { /* ignore */ }
    await sleep(300);
    try { rmSync(PROFILE, {recursive: true, force: true}); } catch { /* ignore */ }
  }
}

main().catch((e) => { console.error(e && e.stack || String(e)); process.exit(1); });

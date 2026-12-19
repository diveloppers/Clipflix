'use client';

import {useMemo, useRef, useState} from 'react';
import {supabase} from '../../../lib/supabase';
import {runLayoutChecks, summarize} from '../../../lib/layoutCheck.mjs';

const WIDTHS = [360, 390, 412];
const PROJECT_TABS = ['clips', 'dubs', 'transcript', 'insights', 'activity'];

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

function loadIframe(src, width, host) {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.src = src;
    iframe.title = src;
    iframe.style.width = width + 'px';
    iframe.style.height = '900px';
    iframe.style.border = '0';
    iframe.style.position = 'absolute';
    iframe.style.left = '0';
    iframe.style.top = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    let done = false;
    const timer = setTimeout(() => finish(new Error('Timed out loading ' + src)), 25000);
    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { iframe.remove(); } catch { /* ignore */ } reject(err); return; }
      resolve(iframe);
    }
    iframe.onload = () => finish(null);
    iframe.onerror = () => finish(new Error('Could not load ' + src));
    host.appendChild(iframe);
  });
}

export default function LayoutCheckPage() {
  const hostRef = useRef(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState([]);
  const [progress, setProgress] = useState('');
  const [open, setOpen] = useState(true);

  const screens = useMemo(() => [
    {name: 'Home', path: '/?tab=home'},
    {name: 'Create', path: '/?tab=create'},
    {name: 'Animation Studio form', path: '/?tab=create&mode=animation'},
    {name: 'Storyboard (sample fixture)', path: '/dev/layout-check/storyboard'},
    {name: 'Projects', path: '/?tab=projects'},
    {name: 'Account', path: '/?tab=account'},
  ], []);

  async function projectId() {
    try {
      const {data} = await supabase.from('projects').select('id').order('created_at', {ascending: false}).limit(1).maybeSingle();
      return data?.id || '';
    } catch { return ''; }
  }

  async function run() {
    if (running) return;
    setRunning(true);
    setResults([]);
    setOpen(true);
    const pid = await projectId();
    const routes = [...screens];
    if (pid) {
      for (const t of PROJECT_TABS) routes.push({name: 'Project · ' + t, path: `/project/${pid}?tab=${t}`});
    }
    const all = [];
    let done = 0;
    const total = routes.length * WIDTHS.length;
    for (const width of WIDTHS) {
      for (const screen of routes) {
        done += 1;
        setProgress(`${done}/${total} · ${screen.name} @ ${width}px`);
        let iframe = null;
        try {
          iframe = await loadIframe(screen.path, width, hostRef.current);
          // Let client-side hydration and the tab deep-link effect settle.
          await wait(1200);
          const doc = iframe.contentDocument;
          const found = runLayoutChecks(doc, {route: screen.name, width});
          all.push({screen: screen.name, path: screen.path, width, findings: found});
        } catch (e) {
          all.push({screen: screen.name, path: screen.path, width, findings: [{route: screen.name, width, selector: 'iframe', problem: String(e?.message || e)}]});
        } finally {
          if (iframe) { try { iframe.remove(); } catch { /* ignore */ } }
        }
        setResults([...all]);
      }
    }
    setProgress('');
    setRunning(false);
  }

  const problemCount = results.reduce((n, r) => n + r.findings.length, 0);

  return (
    <div className='wrap'>
      <div className='page-header'>
        <div>
          <h1 className='page-h1'>Layout check</h1>
          <p className='page-lead'>Loads the app screens in same-origin iframes at {WIDTHS.join(', ')}px and checks for overflow, vertical text, tiny controls, covered buttons, clipped text and small tap targets.</p>
        </div>
        <div className='page-header-actions'>
          <button type='button' className='btn' onClick={run} disabled={running}>{running ? 'Running…' : 'Run checks'}</button>
        </div>
      </div>
      {progress ? <p className='muted'>{progress}</p> : null}
      {results.length ? (
        <p className={problemCount ? 'warn' : 'ok'} style={{fontWeight: 700}}>{problemCount ? `FAIL · ${problemCount} problem${problemCount === 1 ? '' : 's'}` : 'PASS · no layout problems found'}</p>
      ) : null}
      <div ref={hostRef} aria-hidden='true' style={{position: 'relative', width: 0, height: 0, overflow: 'hidden'}} />
      {results.map((r, i) => {
        const pass = !r.findings.length;
        const isOpen = open || !pass;
        return (
          <div key={i} className='card' style={{padding: 12}}>
            <button type='button' className='option-row' style={{borderBottom: 0, padding: 0, minHeight: 44}} onClick={() => setOpen((v) => !v)}>
              <span className='option-label' style={{fontWeight: 700, color: 'var(--text)'}}>{r.screen} · {r.width}px</span>
              <span className='option-value' style={{color: pass ? 'var(--ok)' : 'var(--danger)'}}>{pass ? 'PASS' : 'FAIL · ' + r.findings.length}</span>
            </button>
            {isOpen && r.findings.length ? (
              <ul style={{margin: '8px 0 0', paddingLeft: 18, fontSize: 13, lineHeight: 1.5}}>
                {r.findings.map((f, k) => (
                  <li key={k} style={{overflowWrap: 'anywhere'}}>
                    <code style={{fontSize: 12}}>{f.selector}</code> · {f.problem}
                  </li>
                ))}
              </ul>
            ) : null}
            {isOpen && !r.findings.length ? <div className='tiny' style={{marginTop: 6}}>{summarize([], {route: r.path, width: r.width})}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

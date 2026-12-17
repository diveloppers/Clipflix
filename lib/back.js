'use client';

import { useEffect, useRef } from 'react';

let counter = 0;
const layers = [];
let installed = false;

function handlePop(e) {
  const targetId = e.state && e.state.__cfLayer;
  while (layers.length) {
    const top = layers[layers.length - 1];
    if (top.id === targetId) {
      try { if (top.onState) top.onState(e.state); } catch (err) { console.error(err); }
      break;
    }
    layers.pop();
    try { top.onBack(e.state); } catch (err) { console.error(err); }
  }
}

function install() {
  if (installed || typeof window === 'undefined') return;
  window.addEventListener('popstate', handlePop);
  installed = true;
}

export function backOne(fallback) {
  if (typeof window === 'undefined') return;
  const st = window.history.state;
  if (st && st.__cfLayer) {
    window.history.back();
    return;
  }
  if (typeof fallback === 'function') fallback();
  else if (window.history.length > 1) window.history.back();
}

export function pushSameLayerState(patch) {
  if (typeof window === 'undefined') return;
  const st = window.history.state;
  if (!st || !st.__cfLayer) return;
  window.history.pushState({ ...st, ...(patch || {}) }, '');
}

/**
 * Registers a screen/panel/sheet as one step in browser history.
 * Phone/browser Back closes the top layer (or updates it via onState when the
 * target history entry still belongs to the same layer).
 */
export function useBackLayer(active, onBack, options = {}) {
  const cbRef = useRef(onBack);
  cbRef.current = onBack;
  const onStateRef = useRef(options.onState);
  onStateRef.current = options.onState;
  const metaRef = useRef(options.meta || {});
  metaRef.current = options.meta || {};
  const idRef = useRef(null);
  if (!idRef.current) idRef.current = 'cf' + (++counter);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;
    const id = idRef.current;
    const openedPath = window.location.pathname;
    const entry = {
      id,
      onBack: (state) => { try { cbRef.current && cbRef.current(state); } catch (err) { console.error(err); } },
      onState: (state) => { try { onStateRef.current && onStateRef.current(state); } catch (err) { console.error(err); } },
    };
    layers.push(entry);
    const prev = (window.history.state && typeof window.history.state === 'object') ? window.history.state : {};
    window.history.pushState({ ...prev, __cfLayer: id, ...(metaRef.current || {}) }, '');
    install();

    return () => {
      const idx = layers.lastIndexOf(entry);
      if (idx >= 0) layers.splice(idx, 1);
      const st = window.history.state;
      if (st && st.__cfLayer === id) {
        // Defer so route navigation (which changes pathname) is not undone.
        setTimeout(() => {
          if (window.location.pathname !== openedPath) return;
          const cur = window.history.state;
          if (cur && cur.__cfLayer === id) window.history.back();
        }, 0);
      }
    };
  }, [active]);

  return idRef.current;
}

/** Keeps the root screen from being exited by the phone Back button. */
export function useRootBackGuard() {
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const ensure = () => {
      const st = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
      if (window.location.pathname === '/' && !st.__cfRoot) {
        window.history.pushState({ ...st, __cfRoot: true }, '');
      }
    };
    ensure();
    const onPop = () => {
      if (window.location.pathname !== '/') return;
      if (layers.length) return;
      const st = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
      if (!st.__cfLayer) window.history.pushState({ ...st, __cfRoot: true }, '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
}

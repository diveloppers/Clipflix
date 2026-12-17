'use client';

import { useEffect } from 'react';

export default function Error({ error, reset }) {
  useEffect(() => {
    try { console.error('ClipFlix route error:', error); } catch { /* ignore */ }
  }, [error]);

  function goBack() {
    try {
      if (window.history.length > 1) window.history.back();
      else window.location.href = '/';
    } catch {
      window.location.href = '/';
    }
  }

  return (
    <main className='auth-wrap'>
      <div className='card'>
        <div className='logo' style={{ fontSize: 28 }}>CLIPFLIX</div>
        <h1 className='section-title' style={{ marginTop: 14 }}>Something went wrong</h1>
        <p className='muted' style={{ marginBottom: 10 }}>This screen hit an error. Go back and try again.</p>
        <p className='tiny' style={{ wordBreak: 'break-word' }}>{(error && error.message) || 'Unexpected error'}</p>
        <button type='button' className='btn ghost' style={{ marginTop: 12 }} onClick={goBack}>← Back</button>
        <button type='button' className='btn block' style={{ marginTop: 10 }} onClick={reset}>Try again</button>
      </div>
    </main>
  );
}

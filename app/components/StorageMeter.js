'use client';

import { fmtBytes, STORAGE_LIMIT_BYTES, STORAGE_WARN_BYTES } from '../../lib/storage';

export function StorageMeter({ usage, storageBytes, storageLimitBytes, onCleanup, onFreeSpace, showActions = true }) {
  const used = Number(usage?.userBytes ?? storageBytes ?? 0);
  const limit = Number(usage?.limitBytes ?? storageLimitBytes ?? STORAGE_LIMIT_BYTES);
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  const near = used >= STORAGE_WARN_BYTES;
  const clipsBytes = Number(usage?.clipsBytes || 0);
  const sourcesBytes = Number(usage?.sourcesBytes || 0);
  const clipsFiles = Number(usage?.clipsFiles || 0);
  const sourcesFiles = Number(usage?.sourcesFiles || 0);
  return (
    <div className='card' style={{ padding: 14, marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 700 }}>Storage</div>
        <div className='muted' style={{ fontSize: 13 }}><b>{fmtBytes(used)}</b> of {fmtBytes(limit)} used ({pct}%)</div>
      </div>
      {usage ? (
        <div className='muted' style={{ fontSize: 13, marginTop: 6, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <span>Clips: <b>{fmtBytes(clipsBytes)}</b> ({clipsFiles} file{clipsFiles === 1 ? '' : 's'})</span>
          <span>Sources: <b>{fmtBytes(sourcesBytes)}</b> ({sourcesFiles} file{sourcesFiles === 1 ? '' : 's'})</span>
        </div>
      ) : null}
      <div className='bar' style={{ marginTop: 8 }}><div style={{ width: pct + '%' }} /></div>
      {near ? (
        <div className='warn' style={{ marginTop: 10, marginBottom: 0 }}>
          <div style={{ marginBottom: 8 }}>Storage is above 800 MB. New uploads are blocked at 900 MB. Clean up unused files or free source space to keep uploading.</div>
          {showActions ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onCleanup && <button type='button' className='btn ghost small' onClick={onCleanup}>Clean up storage</button>}
              {onFreeSpace && <button type='button' className='btn ghost small' onClick={onFreeSpace}>Free space</button>}
            </div>
          ) : null}
        </div>
      ) : null}
      {showActions && !near ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {onCleanup && <button type='button' className='btn ghost small' onClick={onCleanup}>Clean up storage</button>}
          {onFreeSpace && <button type='button' className='btn ghost small' onClick={onFreeSpace}>Free space</button>}
        </div>
      ) : null}
      <p className='tiny' style={{ marginTop: 8, marginBottom: 0 }}>Counts what Supabase Storage reports across the clips and sources buckets. Uploads are blocked once you pass 900 MB.</p>
    </div>
  );
}

export default StorageMeter;

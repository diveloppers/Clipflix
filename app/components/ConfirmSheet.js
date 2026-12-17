'use client';

import { useBackLayer } from '../../lib/back';

function formatBytes(n) {
  const v = Number(n);
  if (!v || v <= 0) return '0 MB';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function ConfirmSheet({
  title,
  description,
  body,
  details,
  fileCount,
  bytes,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  progress = null,
  error = '',
  onConfirm,
  onCancel,
  onRetry,
  retryLabel = 'Retry',
  confirmDisabled = false,
  children,
}) {
  useBackLayer(true, () => { if (!busy && onCancel) onCancel(); });
  const text = description || body || '';
  const hasCount = typeof fileCount === 'number';
  const hasBytes = typeof bytes === 'number';
  const pct = progress && typeof progress === 'object' ? progress.percent : progress;
  const showProgress = pct != null || (progress && typeof progress === 'object' && progress.label);
  const close = () => { if (!busy && onCancel) onCancel(); };

  return (
    <div className='sheet-overlay' onClick={close}>
      <div className='sheet confirm-sheet' onClick={(e) => e.stopPropagation()} role='dialog' aria-modal='true' aria-label={title}>
        <div className='sheet-head'>
          <button type='button' className='back-btn' style={{ marginTop: 0, marginBottom: 0 }} onClick={close} disabled={busy}>← Back</button>
          <div className='sheet-title' style={{ flex: 1 }}>{title || 'Confirm'}</div>
          <button type='button' className='sheet-close' onClick={close} aria-label='Close' disabled={busy}>×</button>
        </div>
        {text ? <p className='muted confirm-desc' style={{ marginTop: 0, lineHeight: 1.55 }}>{text}</p> : null}
        {(hasCount || hasBytes) ? (
          <div className='confirm-summary'>
            {hasCount ? <span><b>{fileCount}</b> file{fileCount === 1 ? '' : 's'}</span> : null}
            {hasCount && hasBytes ? <span>·</span> : null}
            {hasBytes ? <span><b>{formatBytes(bytes)}</b></span> : null}
          </div>
        ) : null}
        {details ? <div className='confirm-details'>{details}</div> : null}
        {children}
        {showProgress ? (
          <div style={{ marginTop: 12 }}>
            <div className='bar'><div style={{ width: Math.max(0, Math.min(100, Number(pct) || 0)) + '%' }} /></div>
            <div className='tiny' style={{ marginTop: 4 }}>
              {progress && typeof progress === 'object' && progress.label ? progress.label : `${Math.round(Number(pct) || 0)}%`}
            </div>
          </div>
        ) : null}
        {error ? (
          <div className='err' style={{ marginTop: 12 }}>
            <div>{error}</div>
            {onRetry && !busy ? <button type='button' className='btn ghost small' style={{ marginTop: 8 }} onClick={onRetry}>{retryLabel}</button> : null}
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 18 }}>
          <button type='button' className='btn ghost' onClick={close} disabled={busy}>{cancelLabel}</button>
          {onConfirm ? (
            <button type='button' className={'btn' + (danger ? ' danger' : '')} onClick={onConfirm} disabled={busy || confirmDisabled}>
              {busy ? 'Working...' : confirmLabel}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default ConfirmSheet;

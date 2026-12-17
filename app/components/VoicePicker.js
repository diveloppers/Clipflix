'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { filterVoices, VOICE_GENDER_OPTIONS } from '../../lib/voices';
import { useBackLayer } from '../../lib/back';

const SAMPLE_BLOB_CACHE = new Map();

export function useVoicePlayer(onError) {
  const audioRef = useRef(null);
  const urlRef = useRef('');
  const [playingId, setPlayingId] = useState('');

  function cleanupUrl() {
    // Object URLs are kept in SAMPLE_BLOB_CACHE for reuse during the session.
    urlRef.current = '';
  }

  function stop() {
    try { if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; } } catch { /* ignore */ }
    cleanupUrl();
    setPlayingId('');
  }

  useEffect(() => () => {
    try { if (audioRef.current) audioRef.current.pause(); } catch { /* ignore */ }
    cleanupUrl();
  }, []);

  async function play(voice) {
    if (!voice || !voice.id) return;
    if (playingId === voice.id) { stop(); return; }
    stop();
    try {
      let src = String(voice.preview_url || '').trim();
      let objectUrl = '';
      if (!src) {
        const cached = SAMPLE_BLOB_CACHE.get(voice.id);
        if (cached) src = cached;
        else {
          const { data: { session } } = await supabase.auth.getSession();
          const r = await fetch('/api/voices/preview?voiceId=' + encodeURIComponent(voice.id), {
            headers: { Authorization: 'Bearer ' + (session?.access_token || '') },
          });
          if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            throw new Error(j.error || 'Could not load voice sample');
          }
          const blob = await r.blob();
          objectUrl = URL.createObjectURL(blob);
          SAMPLE_BLOB_CACHE.set(voice.id, objectUrl);
          src = objectUrl;
        }
      }
      if (objectUrl) urlRef.current = objectUrl;
      const a = new Audio(src);
      audioRef.current = a;
      a.onended = () => setPlayingId((cur) => (cur === voice.id ? '' : cur));
      a.onerror = () => { setPlayingId((cur) => (cur === voice.id ? '' : cur)); if (onError) onError('Could not play this voice sample.'); };
      setPlayingId(voice.id);
      await a.play();
    } catch (e) {
      stop();
      if (onError) onError((e && e.message) || 'Could not play voice sample.');
    }
  }

  return { playingId, play, stop };
}

export function GenderFilter({ value, onChange, style }) {
  return (
    <div className='seg' style={{ marginBottom: 0, ...(style || {}) }} role='group' aria-label='Voice gender filter'>
      {VOICE_GENDER_OPTIONS.map(([val, label]) => (
        <button key={val} type='button' className={String(value || 'all') === val ? 'active' : ''} onClick={() => onChange(val)}>{label}</button>
      ))}
    </div>
  );
}

export function VoicePickerList({
  voices,
  value = '',
  onSelect,
  gender = 'all',
  onGenderChange,
  allowAuto = false,
  autoLabel = 'Auto (AI picks)',
  loading = false,
  error = '',
  onRetry,
  onToast,
  maxHeight = 280,
  query: externalQuery,
  onQueryChange,
}) {
  const [internalQuery, setInternalQuery] = useState('');
  const query = externalQuery !== undefined ? externalQuery : internalQuery;
  const setQuery = onQueryChange || setInternalQuery;
  const { playingId, play } = useVoicePlayer(onToast);
  const filtered = useMemo(() => filterVoices(voices || [], { gender, query }), [voices, gender, query]);
  const selected = (voices || []).find((v) => v.id === value);

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <div style={{ flex: '1 1 160px', minWidth: 150 }}>
          <GenderFilter value={gender} onChange={(g) => { if (onGenderChange) onGenderChange(g); }} />
        </div>
        <div className='input-wrap' style={{ flex: '2 1 220px' }}>
          <input placeholder='Search voices (name, accent, gender...)' value={query} onChange={(e) => setQuery(e.target.value)} />
          {query ? <button type='button' className='clear-btn' aria-label='Clear' onClick={() => setQuery('')}>×</button> : null}
        </div>
      </div>

      {error ? (
        <div className='warn' style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{error}</span>
          {onRetry ? <button type='button' className='btn ghost small' onClick={onRetry}>Retry</button> : null}
        </div>
      ) : null}
      {loading ? <p className='muted' style={{ marginTop: 6 }}>Loading full voice list in the background... built-in premade voices are ready now.</p> : null}

      <div style={{ maxHeight, overflow: 'auto', marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {allowAuto ? (
          <div className={'choice-card' + (!value ? ' active' : '')} style={{ alignItems: 'center' }} onClick={() => onSelect && onSelect('')}>
            <input type='radio' name='voicepick' checked={!value} onChange={() => onSelect && onSelect('')} />
            <div className='choice-body' style={{ minWidth: 0 }}>
              <div className='choice-title'>{autoLabel}</div>
              <div className='choice-desc'>AI picks a voice matching the language, tone{gender && gender !== 'all' ? ` and ${gender} gender` : ''}.</div>
            </div>
          </div>
        ) : null}

        {filtered.map((v) => (
          <div key={v.id} className={'choice-card' + (value === v.id ? ' active' : '')} style={{ alignItems: 'center' }} onClick={() => onSelect && onSelect(v.id)}>
            <input type='radio' name='voicepick' checked={value === v.id} onChange={() => onSelect && onSelect(v.id)} />
            <div className='choice-body' style={{ minWidth: 0 }}>
              <div className='choice-title' style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span>{v.name}</span>
                {String(v.category || '').toLowerCase() === 'premade' ? <span className='tiny' style={{ padding: '2px 6px', border: '1px solid #333', borderRadius: 999 }}>Premade</span> : null}
              </div>
              <div className='choice-desc'>{[v.gender, v.age, v.accent, v.use_case].filter(Boolean).join(' · ') || v.description || 'Voice'}</div>
            </div>
            <button
              type='button'
              className='btn ghost small'
              onClick={(e) => { e.stopPropagation(); play(v); }}
              style={{ flexShrink: 0 }}
            >
              {playingId === v.id ? 'Stop' : 'Preview'}
            </button>
          </div>
        ))}
        {!filtered.length && !loading ? <p className='muted' style={{ margin: '6px 0' }}>No voices match this filter.</p> : null}
      </div>
      {selected ? <p className='tiny' style={{ marginTop: 8 }}>Selected: <b>{selected.name}</b></p> : null}
    </div>
  );
}

export function VoicePickerSheet({
  open,
  title = 'Voice',
  voices,
  loading,
  error,
  onRetry,
  value = '',
  onSelect,
  onClose,
  gender = 'all',
  onGenderChange,
  allowAuto = true,
  autoLabel = 'Auto (AI picks)',
  onToast,
}) {
  useBackLayer(!!open, () => { if (onClose) onClose(); });
  if (!open) return null;
  return (
    <div className='sheet-overlay' onClick={onClose}>
      <div className='sheet' onClick={(e) => e.stopPropagation()} role='dialog' aria-modal='true' aria-label={title}>
        <div className='sheet-head'>
          <button type='button' className='back-btn' style={{ marginTop: 0, marginBottom: 0 }} onClick={onClose}>← Back</button>
          <div className='sheet-title' style={{ flex: 1 }}>{title}</div>
          <button type='button' className='sheet-close' onClick={onClose} aria-label='Close'>×</button>
        </div>
        <VoicePickerList
          voices={voices}
          value={value}
          onSelect={(id) => { if (onSelect) onSelect(id); if (onClose) onClose(); }}
          gender={gender}
          onGenderChange={onGenderChange}
          allowAuto={allowAuto}
          autoLabel={autoLabel}
          loading={loading}
          error={error}
          onRetry={onRetry}
          onToast={onToast}
          maxHeight='56vh'
        />
      </div>
    </div>
  );
}

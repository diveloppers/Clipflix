'use client';

import {useCallback, useEffect, useState} from 'react';
import {supabase} from '../../lib/supabase';
import {VoicePickerList} from './VoicePicker';
import {useBackLayer} from '../../lib/back';
import {creditSentence, voiceDoesNotFit, voiceErrorMessage} from '../../lib/voiceCredits.mjs';

const VOICE_LANGUAGES = [
  ['same', 'Same as captions'],
  ['en', 'English'], ['ar', 'Arabic'], ['sw', 'Swahili'], ['fr', 'French'],
  ['es', 'Spanish'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['tr', 'Turkish'],
  ['ru', 'Russian'], ['de', 'German'], ['id', 'Indonesian'], ['ja', 'Japanese'],
  ['ko', 'Korean'], ['zh', 'Chinese'],
];

export default function AddVoiceSheet({
  open,
  onClose,
  title = 'Add voice',
  voices = [],
  voicesLoading = false,
  voicesError = '',
  onRetryVoices,
  value = {},
  onChange,
  onSubmit,
  submitLabel = 'Add voice',
  estimatedChars = 0,
  projectId = '',
  onToast,
  onRenderWithoutVoice,
  onApplyShortened,
  busy = false,
}) {
  const [credit, setCredit] = useState(null);
  const [creditLoading, setCreditLoading] = useState(false);
  const [shortening, setShortening] = useState(false);
  const [proposals, setProposals] = useState(null);

  useBackLayer(!!open, () => { if (onClose) onClose(); });

  const loadCredit = useCallback(async () => {
    setCreditLoading(true);
    try {
      const {data: {session}} = await supabase.auth.getSession();
      const r = await fetch('/api/voices/credits', {headers: {Authorization: 'Bearer ' + (session?.access_token || '')}});
      const j = await r.json().catch(() => ({}));
      setCredit(j && typeof j === 'object' ? j : {available: false, error: 'Could not check credits.'});
    } catch (e) {
      setCredit({available: false, error: (e && e.message) || 'Could not check credits.'});
    }
    setCreditLoading(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setProposals(null);
    loadCredit();
  }, [open, loadCredit]);

  if (!open) return null;

  const v = value || {};
  const blocked = voiceDoesNotFit(credit, estimatedChars);
  const blockedMsg = voiceErrorMessage(credit, estimatedChars);

  async function shorten() {
    if (!projectId) return;
    setShortening(true);
    try {
      const {data: {session}} = await supabase.auth.getSession();
      const r = await fetch('/api/voice/shorten-narration', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '')},
        body: JSON.stringify({projectId, targetChars: Math.max(20, Number(credit?.remaining) || 0)}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not shorten the narration.');
      setProposals(j);
    } catch (e) {
      if (onToast) onToast((e && e.message) || String(e));
    }
    setShortening(false);
  }

  return (
    <div className='sheet-overlay' onClick={onClose}>
      <div className='sheet' onClick={(e) => e.stopPropagation()} role='dialog' aria-modal='true' aria-label={title}>
        <div className='sheet-head'>
          <button type='button' className='back-btn' style={{marginTop: 0, marginBottom: 0}} onClick={onClose}>← Back</button>
          <div className='sheet-title' style={{flex: 1}}>{title}</div>
          <button type='button' className='sheet-close' onClick={onClose} aria-label='Close'>×</button>
        </div>

        <div className='voice-credit-card'>
          <div className='voice-credit-head'>
            <b>ElevenLabs credits</b>
            <button type='button' className='btn ghost small' onClick={loadCredit} disabled={creditLoading}>{creditLoading ? 'Checking…' : 'Refresh'}</button>
          </div>
          {credit ? (
            <>
              <div className='tiny'>{creditSentence(credit, estimatedChars)}</div>
              {blocked ? <div className='warn' style={{marginTop: 6, marginBottom: 0}}>{blockedMsg}</div> : null}
              {credit.available === false ? <div className='tiny' style={{marginTop: 4}}>You can still render without voice.</div> : null}
            </>
          ) : <div className='tiny'>{creditLoading ? 'Checking your ElevenLabs plan…' : 'Credits not checked yet.'}</div>}
        </div>

        <div style={{marginTop: 12}}>
          <VoicePickerList
            voices={voices}
            value={v.mode === 'manual' ? (v.voiceId || '') : ''}
            onSelect={(id) => onChange && onChange(id ? {mode: 'manual', voiceId: id} : {mode: 'auto', voiceId: ''})}
            gender={v.gender || 'all'}
            onGenderChange={(g) => onChange && onChange({gender: g})}
            allowAuto
            autoLabel={'Auto' + (v.gender && v.gender !== 'all' ? ` (${v.gender})` : ' (AI picks)')}
            loading={voicesLoading}
            error={voicesError}
            onRetry={onRetryVoices}
            onToast={onToast}
            maxHeight='38vh'
          />
        </div>

        <div className='field-grid' style={{marginTop: 12}}>
          <div>
            <label style={{marginTop: 0}}>Mix mode</label>
            <select value={v.mix || 'duck'} onChange={(e) => onChange && onChange({mix: e.target.value})}>
              <option value='duck'>Add voice (duck original)</option>
              <option value='replace'>Replace original audio</option>
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Voice language</label>
            <select value={v.language || 'same'} onChange={(e) => onChange && onChange({language: e.target.value})}>
              {VOICE_LANGUAGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>
        </div>
        <div style={{marginTop: 10}}>
          <label>Voice volume ({Math.round((Number(v.volume ?? 0.9)) * 100)}%)</label>
          <input type='range' min='0.2' max='1.5' step='0.05' value={v.volume ?? 0.9} onChange={(e) => onChange && onChange({volume: Number(e.target.value)})} />
        </div>

        {blocked ? (
          <div style={{marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap'}}>
            <button type='button' className='btn ghost small' onClick={() => { if (onRenderWithoutVoice) onRenderWithoutVoice(); else onClose && onClose(); }}>Render without voice</button>
            <button type='button' className='btn ghost small' onClick={onClose}>Add voice later</button>
            {projectId ? <button type='button' className='btn ghost small' onClick={shorten} disabled={shortening}>{shortening ? 'Shortening…' : 'Shorten narration to fit my credits'}</button> : null}
          </div>
        ) : null}

        {proposals && Array.isArray(proposals.narrations) ? (
          <div className='shorten-review'>
            <div className='tiny' style={{marginBottom: 6}}>
              Review the shortened narration ({Number(proposals.beforeChars || 0).toLocaleString()} → {Number(proposals.afterChars || 0).toLocaleString()} characters). Nothing is voiced until you apply it.
            </div>
            {proposals.narrations.map((n, i) => (
              <div key={n.id || i} className='shorten-line'>
                <div className='tiny' style={{opacity: .7}}>Scene {i + 1}</div>
                <div style={{fontSize: 13, overflowWrap: 'anywhere'}}>{n.narration}</div>
              </div>
            ))}
            <div style={{display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8}}>
              <button type='button' className='btn small' onClick={() => { if (onApplyShortened) onApplyShortened(proposals.narrations); setProposals(null); }}>Apply shortened narration</button>
              <button type='button' className='btn ghost small' onClick={() => setProposals(null)}>Discard</button>
            </div>
          </div>
        ) : null}

        <div className='sheet-actions'>
          <button type='button' className='btn' disabled={busy || blocked} onClick={() => onSubmit && onSubmit(v)}>{busy ? 'Starting…' : submitLabel}</button>
          <button type='button' className='btn ghost' onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

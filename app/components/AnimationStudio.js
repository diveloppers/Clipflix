'use client';

import {useEffect, useState} from 'react';
import {supabase} from '../../lib/supabase';
import {VoicePickerSheet} from './VoicePicker';
import {normalizeCaptionFont} from '../../lib/captionFonts';
import {
  ANIMATION_STYLES, ANIMATION_STYLE_LABELS, ANIMATION_FORMATS, ANIMATION_LENGTHS,
  ANIMATION_THEMES, ANIMATION_ACCENT_COLORS, MAX_ACCENT_COLORS,
  CAPTION_STYLE_IDS, CAPTION_SIZE_IDS, CAPTION_POSITION_IDS,
} from '../../remotion/animation/vocab.mjs';
import {estimateAnimationRenderSeconds, animationStyleLimit, estimate3dAllowed} from '../../lib/animationPlan.mjs';
import {checkAnimationRequest} from '../../lib/animationSafety.mjs';
import {formatEstimate} from '../../lib/remotionOptions.mjs';

const LANG_OPTIONS = [['auto', 'Auto'], ['en', 'English'], ['ar', 'Arabic'], ['sw', 'Swahili'], ['fr', 'French'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['ru', 'Russian'], ['de', 'German'], ['id', 'Indonesian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese']];

export function animationEstimates({lengthSec = 60, style = 'stickman', format = '9:16', voice = true}) {
  const scenes = Math.max(5, Math.min(20, Math.round(lengthSec / 6)));
  const durations = Array.from({length: scenes}, () => lengthSec / scenes);
  const renderSeconds = estimateAnimationRenderSeconds({scenes: durations.map(() => ({narration: ''}))}, {style, format, durations});
  const voiceChars = voice ? Math.round(lengthSec * 14) : 0;
  return {scenes, renderSeconds, voiceChars};
}

export default function AnimationStudioCard({
  toast, projects = [], voices = [], voicesLoading, voicesError, onRetryVoices,
  selectedMode, onOpen, onBack, onDone, onStartJob,
}) {
  const [inputMode, setInputMode] = useState('topic');
  const [topic, setTopic] = useState('');
  const [fromProjectId, setFromProjectId] = useState('');
  const [style, setStyle] = useState('stickman');
  const [format, setFormat] = useState('9:16');
  const [lengthSec, setLengthSec] = useState(60);
  const [theme, setTheme] = useState('light');
  const [accents, setAccents] = useState([]);
  const [language, setLanguage] = useState('auto');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceMode, setVoiceMode] = useState('auto');
  const [voiceId, setVoiceId] = useState('');
  const [voiceGender, setVoiceGender] = useState('all');
  const [voiceSheet, setVoiceSheet] = useState(false);
  const [sfx, setSfx] = useState(true);
  const [captionStyle, setCaptionStyle] = useState('pop');
  const [captionSize, setCaptionSize] = useState('large');
  const [captionPosition, setCaptionPosition] = useState('lower');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [threeDBenchmark, setThreeDBenchmark] = useState(null);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('clipflix:animation3d');
      setThreeDBenchmark(raw ? JSON.parse(raw) : null);
    } catch { setThreeDBenchmark(null); }
  }, []);
  const est = animationEstimates({lengthSec, style, format, voice: voiceEnabled});
  const est3d = animationEstimates({lengthSec: Math.min(60, lengthSec), style: '3d', format, voice: voiceEnabled});
  const threeDAllowed = !!threeDBenchmark?.ok && estimate3dAllowed(threeDBenchmark.estimate60Seconds || est3d.renderSeconds);
  const threeDReason = !threeDBenchmark
    ? 'Run "Test 3D" in Account first. 3D only turns on when the benchmark estimates under 15 minutes for 60 seconds.'
    : (!threeDBenchmark.ok ? 'The 3D benchmark did not pass on this deployment.' : (!estimate3dAllowed(threeDBenchmark.estimate60Seconds || est3d.renderSeconds) ? '3D is hidden: a 60 second render would take over 15 minutes.' : ''));
  const maxSec = animationStyleLimit(style);
  const lengthOptions = ANIMATION_LENGTHS.filter((n) => style === '3d' ? n <= 60 : true);
  const styleOptions = ANIMATION_STYLES.filter((s) => s !== '3d' || threeDAllowed);

  const voiceValue = voiceMode === 'manual' ? voiceId : '';
  const selectedVoice = voices.find((v) => v.id === voiceId);
  const voiceLabel = voiceMode === 'manual' && selectedVoice
    ? `${selectedVoice.name}${selectedVoice.gender ? ` (${selectedVoice.gender})` : ''}`
    : (voiceMode === 'none' ? 'No voice' : 'Auto' + (voiceGender !== 'all' ? ` (${voiceGender})` : ' (AI picks)'));

  function toggleAccent(hex) {
    setAccents((cur) => cur.includes(hex) ? cur.filter((c) => c !== hex) : (cur.length >= MAX_ACCENT_COLORS ? cur : [...cur, hex]));
  }

  async function start() {
    setBusy(true); setError('');
    try {
      const source = inputMode === 'existing'
        ? (projects || []).find((p) => p.id === fromProjectId)
        : null;
      if (inputMode === 'existing' && !source) throw new Error('Pick a project first.');
      if (inputMode === 'topic' && !topic.trim()) throw new Error('Type a topic, idea or paste a script first.');
      const text = inputMode === 'existing' ? (source?.video_title || source?.title || '') : topic;
      const safety = checkAnimationRequest(topic);
      if (!safety.ok) throw new Error(safety.reason);
      if (style === '3d' && !threeDAllowed) throw new Error(threeDReason || '3D is not available.');
      const effLength = Math.min(Number(lengthSec) || 60, maxSec);

      const animation = {
        style, format, lengthSec: effLength, theme, accents: accents.slice(0, MAX_ACCENT_COLORS),
        language, sfx: !!sfx,
        captions: {enabled: true, style: captionStyle, size: captionSize, position: captionPosition, font: normalizeCaptionFont('poppins')},
        voice: {enabled: !!voiceEnabled, mode: voiceEnabled ? voiceMode : 'none', voiceId: voiceEnabled && voiceMode === 'manual' ? voiceId : '', voiceGender: voiceEnabled ? voiceGender : 'all'},
        fromProjectId: inputMode === 'existing' ? fromProjectId : '',
        sourceText: inputMode === 'topic' ? topic.trim() : '',
      };
      const options = {
        outputType: 'animation',
        animation,
        language: language || 'auto',
        captionSize, captionFont: normalizeCaptionFont('poppins'), captionStyle: 'bold',
        voiceover: {
          enabled: !!voiceEnabled, mode: voiceEnabled ? voiceMode : 'none',
          voiceId: voiceEnabled && voiceMode === 'manual' ? voiceId : '', voiceName: '', mix: 'replace', volume: 1,
          language: 'same', gender: voiceEnabled ? voiceGender : 'all',
        },
      };
      const {data: p, error: pe} = await supabase.from('projects').insert({
        source_type: 'idea',
        source_url: null,
        title: inputMode === 'existing' ? `Animation: ${String(source?.video_title || source?.title || 'project').slice(0, 80)}` : (topic.trim().slice(0, 80) || 'Animation'),
        clip_length: '30-60',
        quality: '1080',
        options,
        output_formats: [format],
        status: 'fetched',
      }).select().single();
      if (pe) throw pe;
      const {data: j, error: je} = await supabase.from('jobs').insert({project_id: p.id, type: 'animation'}).select().single();
      if (je) throw je;
      if (onStartJob) await onStartJob(p.id, j.id, 'animation_script');
      toast && toast('Animation Studio project created. Writing the storyboard...', 'success');
      if (onDone) onDone(p);
      window.location.href = '/project/' + p.id;
    } catch (e) {
      setError((e && e.message) || String(e));
    }
    setBusy(false);
  }

  if (selectedMode === null) {
    return (
      <button type='button' className='mode-card mode-card-btn' onClick={onOpen} aria-label='Animation Studio: make your own animated video (stickman or cartoon)'>
        <span className='mode-icon' aria-hidden='true'>🎨</span>
        <span className='mode-text'>
          <span className='mode-title'>Animation Studio</span>
          <span className='mode-desc'>Make your own animated video (stickman or cartoon).</span>
        </span>
        <span className='mode-chev' aria-hidden='true'>›</span>
      </button>
    );
  }
  if (selectedMode !== 'animation') return null;

  return (
    <div>
      <button type='button' className='back-btn' onClick={onBack}>← Back</button>
      <div className='card' style={{padding: 16}}>
        <h2 className='section-title' style={{marginBottom: 4}}>Animation Studio</h2>
        <p className='muted' style={{marginTop: 0}}>Make your own animated video (stickman or cartoon).</p>

        <div className='seg' style={{marginBottom: 10}}>
          <button type='button' className={inputMode === 'topic' ? 'active' : ''} onClick={() => setInputMode('topic')}>Topic / script</button>
          <button type='button' className={inputMode === 'existing' ? 'active' : ''} onClick={() => setInputMode('existing')}>Existing project</button>
        </div>
        {inputMode === 'topic' ? (
          <>
            <label style={{marginTop: 0}}>Topic, idea or pasted script</label>
            <textarea value={topic} onChange={(e) => setTopic(e.target.value)} rows={4} placeholder='e.g. How volcanoes work, explained in 60 seconds' style={{width: '100%', resize: 'vertical', minHeight: 96}} />
          </>
        ) : (
          <>
            <label style={{marginTop: 0}}>Turn an existing project&apos;s transcript into an animation</label>
            <select value={fromProjectId} onChange={(e) => setFromProjectId(e.target.value)}>
              <option value=''>Pick a project...</option>
              {(projects || []).map((p) => <option key={p.id} value={p.id}>{p.video_title || p.title || p.id}</option>)}
            </select>
            <p className='tiny' style={{marginTop: 6}}>The transcript is reused. The original project is not changed.</p>
          </>
        )}

        <div className='field-grid' style={{marginTop: 10}}>
          <div>
            <label style={{marginTop: 0}}>Style</label>
            <select value={style} onChange={(e) => { setStyle(e.target.value); if (e.target.value === '3d') setLengthSec(60); }}>
              {styleOptions.map((s) => <option key={s} value={s}>{ANIMATION_STYLE_LABELS[s]}</option>)}
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Format</label>
            <select value={format} onChange={(e) => setFormat(e.target.value)}>
              {ANIMATION_FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Length</label>
            <select value={lengthSec} onChange={(e) => setLengthSec(Number(e.target.value))}>
              {lengthOptions.map((n) => <option key={n} value={n}>{n} seconds</option>)}
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Theme</label>
            <select value={theme} onChange={(e) => setTheme(e.target.value)}>
              {ANIMATION_THEMES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Language</label>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANG_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Sound effects</label>
            <select value={sfx ? 'on' : 'off'} onChange={(e) => setSfx(e.target.value === 'on')}>
              <option value='on'>On</option>
              <option value='off'>Off</option>
            </select>
          </div>
        </div>

        <label style={{marginTop: 10}}>Accent colors (up to {MAX_ACCENT_COLORS})</label>
        <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
          {ANIMATION_ACCENT_COLORS.map((hex) => (
            <button key={hex} type='button' aria-label={'Accent ' + hex} onClick={() => toggleAccent(hex)} style={{width: 30, height: 30, borderRadius: 99, background: hex, border: accents.includes(hex) ? '3px solid #fff' : '1px solid #555', boxShadow: accents.includes(hex) ? '0 0 0 2px #222' : 'none', cursor: 'pointer'}} />
          ))}
        </div>

        <label style={{marginTop: 12}}>Voice</label>
        <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
          <button type='button' className={'btn ghost small' + (voiceEnabled ? '' : ' active')} onClick={() => setVoiceEnabled(false)}>No voice</button>
          <button type='button' className='btn ghost small' onClick={() => setVoiceSheet(true)}>{voiceLabel}</button>
        </div>

        <div className='field-grid' style={{marginTop: 12}}>
          <div>
            <label style={{marginTop: 0}}>Caption style</label>
            <select value={captionStyle} onChange={(e) => setCaptionStyle(e.target.value)}>{CAPTION_STYLE_IDS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Caption size</label>
            <select value={captionSize} onChange={(e) => setCaptionSize(e.target.value)}>{CAPTION_SIZE_IDS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </div>
          <div>
            <label style={{marginTop: 0}}>Caption position</label>
            <select value={captionPosition} onChange={(e) => setCaptionPosition(e.target.value)}>{CAPTION_POSITION_IDS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </div>
        </div>

        <div style={{marginTop: 12, padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12}}>
          <div className='tiny'>Estimated render time: <b style={{color: '#ddd'}}>{formatEstimate(est.renderSeconds)}</b> · about <b style={{color: '#ddd'}}>{est.scenes}</b> scenes</div>
          <div className='tiny' style={{marginTop: 4}}>ElevenLabs characters: <b style={{color: '#ddd'}}>{voiceEnabled ? est.voiceChars.toLocaleString() : '0'}</b>{voiceEnabled ? '' : ' (no voice)'}</div>
          <div className='tiny' style={{marginTop: 6, color: '#f6c36a'}}>Drawn 2D animation, not AI generated video.</div>
          {style === '3d' && <div className='tiny' style={{marginTop: 4}}>3D beta: {threeDReason}</div>}
        </div>
        {error && <p className='err' style={{marginTop: 8, marginBottom: 0}}>{error}</p>}
        <button className='btn block' style={{marginTop: 12}} onClick={start} disabled={busy}>{busy ? 'Starting...' : 'Start'}</button>
      </div>
      <VoicePickerSheet
        open={voiceSheet}
        title='Voice'
        voices={voices}
        loading={voicesLoading}
        error={voicesError}
        onRetry={onRetryVoices}
        value={voiceValue}
        gender={voiceGender}
        onGenderChange={setVoiceGender}
        allowAuto
        autoLabel={'Auto' + (voiceGender !== 'all' ? ` (${voiceGender})` : ' (AI picks)')}
        onSelect={(id) => {
          setVoiceEnabled(true);
          if (!id) { setVoiceMode('auto'); setVoiceId(''); }
          else { setVoiceMode('manual'); setVoiceId(id); }
        }}
        onClose={() => setVoiceSheet(false)}
        onToast={toast}
      />
    </div>
  );
}

'use client';

// Full-screen per-clip editor. The preview is a Remotion Player over the clean
// low-res cut stored in clips.raw_path, so what you see matches the final
// animated render. Fast renders use the same plan through the FFmpeg pipeline.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Player } from '@remotion/player';
import { ClipAnimated } from '../../remotion/compositions/ClipAnimated';
import { FORMAT_SIZES } from '../../lib/remotionOptions.mjs';
import { CAPTION_Y_PRESETS } from '../../lib/overlayLayout.mjs';
import { normalizePresenter } from '../../lib/presenter.mjs';
import PresenterOptions from './PresenterOptions';
import { supabase } from '../../lib/supabase';
import {
  CAPTION_ANCHORS,
  CAPTION_FONTS,
  CAPTION_PRESETS,
  CAPTION_SIZE_IDS,
  DEFAULT_CAPTION_Y,
  EDITOR_FORMATS,
  TITLE_DURATIONS,
  TITLE_POSITIONS,
  TITLE_STYLES,
  TRANSLATE_LANGUAGES,
  estimateRenderSeconds,
  formatEstimate,
  normalizePlan,
} from '../../lib/clipPlan.mjs';

const PRESET_LABELS = {pop: 'Pop', karaoke: 'Karaoke', box: 'Boxed', typewriter: 'Typewriter', bounce: 'Bounce'};
const SIZE_LABELS = {small: 'Small', medium: 'Medium', large: 'Large', xl: 'XL'};
const FONT_LABELS = {anton: 'Anton', montserrat: 'Montserrat', poppins: 'Poppins', bebas_neue: 'Bebas Neue', bangers: 'Bangers', noto_sans: 'Noto Sans'};
const TITLE_DURATION_LABELS = {full: 'Whole clip', '3s': 'First 3s', '10s': 'First 10s'};
const TITLE_POSITION_LABELS = {top: 'Top', center: 'Center', bottom: 'Bottom'};
const TITLE_STYLE_LABELS = {pill: 'Pill', banner: 'Banner', plain: 'Plain'};

async function api(path, body) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '')},
    body: JSON.stringify(body || {}),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
  return j;
}

async function waitForJob(jobId, onProgress) {
  const deadline = Date.now() + 6 * 60 * 1000;
  while (Date.now() < deadline) {
    const { data: job, error } = await supabase
      .from('jobs').select('status,stage,progress,error').eq('id', jobId).maybeSingle();
    if (error) throw error;
    if (job) {
      onProgress?.(job);
      if (job.status === 'done') return job;
      if (job.status === 'failed') throw new Error(job.error || 'The cloud job failed.');
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('The cloud job is still running. Check the Activity tab for progress.');
}

// Debounce expensive preview work (300 ms) while sliders and text are edited.
function useDebouncedValue(value, ms = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

function languageOf(code) {
  const s = String(code || '').toLowerCase();
  const use = (!s || s === 'original' || s === 'auto') ? 'en' : s;
  const rtl = ['ar', 'he', 'fa', 'ur'].some((c) => use.startsWith(c));
  return {code: use, lang: rtl ? (use === 'ur' ? 'ur-PK' : 'ar-SA') : (use === 'en' ? 'en-US' : use), dir: rtl ? 'rtl' : 'ltr'};
}

function clock(t) {
  const n = Math.max(0, Number(t) || 0);
  const m = Math.floor(n / 60);
  const s = n - m * 60;
  return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
}

function nudge(value, delta, min, max) {
  return Math.max(min, Math.min(max, Math.round((Number(value) + delta) * 10) / 10));
}

function NudgeRow({ label, value, min, max, onChange }) {
  return (
    <div className='editor-nudge'>
      <span className='tiny'>{label}</span>
      <div className='editor-nudge-btns'>
        <button className='btn ghost small' onClick={() => onChange(nudge(value, -1, min, max))} title={'−1s ' + label}>-1s</button>
        <button className='btn ghost small' onClick={() => onChange(nudge(value, -0.1, min, max))} title={'−0.1s ' + label}>-0.1</button>
        <input type='number' step='0.1' min={min} max={max} value={Number(value).toFixed(1)} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
        <button className='btn ghost small' onClick={() => onChange(nudge(value, 0.1, min, max))} title={'+0.1s ' + label}>+0.1</button>
        <button className='btn ghost small' onClick={() => onChange(nudge(value, 1, min, max))} title={'+1s ' + label}>+1s</button>
      </div>
    </div>
  );
}

export default function ClipEditor({ projectId, clip, onClose, onChanged }) {
  const clipId = clip?.id || '';
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [jobInfo, setJobInfo] = useState(null);
  const [rawPath, setRawPath] = useState('');
  const [rawUrl, setRawUrl] = useState('');
  const [rawRange, setRawRange] = useState(null);
  const [hasSource, setHasSource] = useState(false);
  const [overlayDefaults, setOverlayDefaults] = useState({});
  const [renderVersion, setRenderVersion] = useState(1);
  const [editedAt, setEditedAt] = useState('');
  const [translateLang, setTranslateLang] = useState('es');

  const loadPlan = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const j = await api('/api/clip/editor/plan', {projectId, clipId});
      const p = normalizePlan(j.plan);
      setPlan(p);
      setOverlayDefaults(j.overlayDefaults || {});
      setRawPath(j.rawPath || '');
      setHasSource(!!j.hasSource);
      setRenderVersion(Number(j.renderVersion) || 1);
      setEditedAt(j.editedAt || '');
      const rt = p.rawTrim || {start: p.trim.originalStart, end: p.trim.originalEnd};
      setRawRange({start: Number(rt.start), end: Number(rt.end)});
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [clipId, projectId]);

  useEffect(() => { loadPlan(); }, [loadPlan]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  useEffect(() => {
    let off = false;
    if (!rawPath) { setRawUrl(''); return undefined; }
    (async () => {
      try {
        const { data, error: se } = await supabase.storage.from('clips').createSignedUrl(rawPath, 3600);
        if (se) throw se;
        if (!off) setRawUrl(data?.signedUrl || '');
      } catch {
        if (!off) setRawUrl('');
      }
    })();
    return () => { off = true; };
  }, [rawPath]);

  const needsReprepare = useMemo(() => {
    if (!plan || !rawRange) return false;
    return plan.trim.start < rawRange.start - 0.06 || plan.trim.end > rawRange.end + 0.06;
  }, [plan, rawRange]);

  // The editor preview only needs to update after the user pauses, not on
  // every keystroke or slider tick.
  const previewPlan = useDebouncedValue(plan, 300);

  const previewRange = useMemo(() => {
    if (!previewPlan || !rawRange) return {start: 0, end: 1};
    const start = Math.max(previewPlan.trim.start, rawRange.start);
    const end = Math.min(previewPlan.trim.end, rawRange.end);
    return {start, end: Math.max(start + 0.1, end)};
  }, [previewPlan, rawRange]);

  const captions = useMemo(() => {
    if (!previewPlan) return [];
    const lineStarts = new Set((previewPlan.lines || []).map((l) => l[0]));
    return previewPlan.words.map((w, i) => ({
      text: (lineStarts.has(i) ? '' : ' ') + w.w,
      startMs: Math.max(0, (w.s - previewRange.start) * 1000),
      endMs: Math.max(1, (w.e - previewRange.start) * 1000),
      timestampMs: null,
      confidence: null,
    })).filter((t) => t.endMs > 0 && t.startMs < (previewRange.end - previewRange.start) * 1000 + 200);
  }, [previewPlan, previewRange]);

  const playerProps = useMemo(() => {
    if (!previewPlan) return null;
    const dur = Math.max(0.1, previewRange.end - previewRange.start);
    return {
      format: previewPlan.format,
      template: previewPlan.template || 'clip_modern',
      captionPreset: previewPlan.captions.preset,
      captionSize: previewPlan.captions.size,
      theme: previewPlan.theme || 'viral',
      language: languageOf(previewPlan.captions.language),
      fps: 30,
      durationInFrames: Math.max(1, Math.min(5400, Math.round(dur * 30))),
      sourceUrl: rawUrl,
      clipStart: 0,
      clipEnd: dur,
      crop: {mode: 'blur', samples: []},
      captions,
      hookText: previewPlan.title.enabled ? previewPlan.title.text : '',
      showHook: previewPlan.title.enabled && !!previewPlan.title.text,
      emojis: {},
      showEmojis: false,
      lowerThird: '',
      creditLine: '',
      font: previewPlan.captions.font,
      progressBar: true,
      titleDuration: previewPlan.title.duration,
      titlePosition: previewPlan.title.position,
      titleStyle: previewPlan.title.style,
      captionPositionY: previewPlan.captions.positionY,
      captionAnchor: previewPlan.captions.anchor,
      presenter: previewPlan.presenter,
    };
  }, [captions, previewPlan, previewRange, rawUrl]);

  const estimateSeconds = useMemo(() => {
    if (!plan) return 0;
    return estimateRenderSeconds({durationSeconds: plan.trim.end - plan.trim.start, engine: plan.engine, formats: 1});
  }, [plan]);

  const setTrim = (which, raw) => {
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    setPlan((prev) => {
      if (!prev) return prev;
      const trim = {...prev.trim};
      if (which === 'start') trim.start = Math.min(val, trim.end - 0.1);
      else trim.end = Math.max(val, trim.start + 0.1);
      trim.start = Math.max(0, trim.start);
      if (!hasSource) {
        trim.start = Math.max(trim.start, trim.originalStart);
        trim.end = Math.min(trim.end, trim.originalEnd);
      }
      return {...prev, trim};
    });
  };

  const setFormat = (fmt) => {
    const d = (overlayDefaults && overlayDefaults[fmt]) || {};
    setPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        format: fmt,
        captions: {...prev.captions, positionY: Number(d.captionY ?? DEFAULT_CAPTION_Y[fmt]), anchor: d.anchor || prev.captions.anchor},
      };
    });
  };

  const setPresenter = (updater) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const next = typeof updater === 'function' ? updater(prev.presenter) : updater;
      return {
        ...prev,
        presenter: normalizePresenter(next, { durationSeconds: prev.trim.end - prev.trim.start, format: prev.format }),
      };
    });
  };

  const setWordText = (idx, text) => {    setPlan((prev) => prev ? {...prev, words: prev.words.map((w, i) => (i === idx ? {...w, w: text} : w))} : prev);
  };

  const splitLine = (li, afterIdx) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const line = prev.lines[li] || [];
      const cut = line.indexOf(afterIdx);
      if (cut < 0 || cut >= line.length - 1) return prev;
      const lines = [...prev.lines];
      lines.splice(li, 1, line.slice(0, cut + 1), line.slice(cut + 1));
      return {...prev, lines};
    });
  };

  const mergeLine = (li) => {
    setPlan((prev) => {
      if (!prev || li >= prev.lines.length - 1) return prev;
      const lines = [...prev.lines];
      lines.splice(li, 2, [...(lines[li] || []), ...(lines[li + 1] || [])]);
      return {...prev, lines};
    });
  };

  const moveLine = (li, dir) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const to = li + dir;
      if (to < 0 || to >= prev.lines.length) return prev;
      const lines = [...prev.lines];
      [lines[li], lines[to]] = [lines[to], lines[li]];
      return {...prev, lines};
    });
  };

  const saveDraft = async () => {
    if (!plan) return;
    setBusy('save'); setError(''); setMsg('');
    try {
      await api('/api/clip/editor/save', {projectId, clipId, plan: {...plan, rawTrim: rawRange}});
      setMsg('Draft saved. Only this clip changed.');
      onChanged?.();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy('');
    }
  };

  const resetPlan = async () => {
    setBusy('reset'); setError(''); setMsg('');
    try {
      await api('/api/clip/editor/save', {projectId, clipId, reset: true});
      await loadPlan();
      setMsg('Reset to the original AI-generated clip options.');
      onChanged?.();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy('');
    }
  };

  const prepareRaw = async () => {
    if (!plan) return;
    setBusy('prepare'); setError(''); setMsg('');
    try {
      if (!hasSource) throw new Error('The source video was removed from storage. Upload the video again to prepare the editor preview.');
      const next = normalizePlan({...plan, rawTrim: rawRange});
      const j = await api('/api/clip/editor/prepare-raw', {projectId, clipId, clipPlan: next, force: true});
      await waitForJob(j.jobId, setJobInfo);
      setRawRange({...next.trim});
      await loadPlan();
      setMsg('Clean preview cut ready.');
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(''); setJobInfo(null);
    }
  };

  const regenerate = async () => {
    if (!plan) return;
    setBusy('render'); setError(''); setMsg(''); setJobInfo(null);
    try {
      const j = await api('/api/clip/editor/render', {projectId, clipId, plan});
      const done = await waitForJob(j.jobId, setJobInfo);
      if (done?.status === 'done') {
        setRenderVersion((v) => v + 1);
        await loadPlan();
        setMsg('Clip regenerated. The previous version was kept until the new file was verified.');
        onChanged?.();
      }
    } catch (e) {
      // The job/clip error is shown verbatim. Old outputs were never swapped.
      setError(e.message || String(e));
      onChanged?.();
    } finally {
      setBusy(''); setJobInfo(null);
    }
  };

  const translate = async () => {
    if (!plan) return;
    setBusy('translate'); setError(''); setMsg('');
    try {
      // Re-translate always starts from the original words, never from an
      // already translated text (which would translate twice).
      const originalWords = plan.translationOriginalWords || plan.words;
      const j = await api('/api/clip/editor/translate', {projectId, clipId, language: translateLang, words: originalWords});
      setPlan((prev) => prev ? {
        ...prev,
        words: j.words,
        translationOriginalWords: originalWords,
        captions: {...prev.captions, language: translateLang, translatedFrom: prev.translationOriginalWords ? prev.captions.translatedFrom : prev.captions.language},
      } : prev);
      setMsg('Captions translated. Word timing and line breaks were preserved.');
    } catch (e) {
      // Keep the original text when translation fails.
      setError(e.message || String(e));
    } finally {
      setBusy('');
    }
  };

  if (!plan) {
    return (
      <div className='editor-shell' role='dialog' aria-modal='true' aria-label='Clip editor'>
        <div className='editor-head'>
          <div className='editor-head-title'>Clip editor</div>
          <button className='btn ghost small' onClick={onClose}>Close</button>
        </div>
        <div className='editor-loading'>{error ? <span className='err'>{error}</span> : 'Loading clip editor...'}</div>
      </div>
    );
  }

  const [pw, ph] = FORMAT_SIZES[plan.format] || FORMAT_SIZES['9:16'];
  // The live preview renders at half resolution: same layout, a quarter of the
  // pixels, much cheaper on a phone. The final render is always full quality.
  const previewW = Math.max(180, Math.round(pw / 2));
  const previewH = Math.max(180, Math.round((previewW * ph) / pw));
  const tlMin = hasSource ? Math.max(0, plan.trim.originalStart - 30) : plan.trim.originalStart;
  const tlMax = hasSource ? Math.max(plan.trim.originalEnd + 60, plan.trim.end + 1) : plan.trim.originalEnd;
  const pct = (v) => Math.max(0, Math.min(100, ((v - tlMin) / Math.max(0.1, tlMax - tlMin)) * 100));
  const left = pct(plan.trim.start);
  const width = Math.max(0.5, pct(plan.trim.end) - left);
  const busyLabel = busy === 'render' ? 'Rendering clip' : busy === 'prepare' ? 'Preparing preview cut' : busy === 'translate' ? 'Translating captions' : busy === 'save' ? 'Saving draft' : 'Working';

  return (
    <div className='editor-shell' role='dialog' aria-modal='true' aria-label='Clip editor'>
      <div className='editor-head'>
        <div className='editor-head-title'>
          <div style={{ fontWeight: 800 }}>{clip?.title || 'Clip editor'}</div>
          <div className='tiny'>Version {renderVersion}{editedAt ? ' · edited ' + new Date(editedAt).toLocaleString() : ''} · {plan.engine === 'remotion' ? 'Animated' : 'Fast'}</div>
        </div>
        <div className='editor-head-actions'>
          <button className='btn ghost small' onClick={onClose} disabled={!!busy}>Close</button>
        </div>
      </div>

      <div className='editor-body'>
        <div className='editor-left'>
          <div className='editor-preview' style={{ aspectRatio: `${pw} / ${ph}` }}>
            {rawUrl && playerProps ? (
              <div style={{ width: '100%', height: '100%', borderRadius: 12, overflow: 'hidden', background: '#000' }}>
                <Player
                  component={ClipAnimated}
                  inputProps={playerProps}
                  durationInFrames={playerProps.durationInFrames}
                  compositionWidth={previewW}
                  compositionHeight={previewH}
                  fps={30}
                  style={{ width: '100%', height: '100%' }}
                  controls
                  loop
                  initiallyMuted
                />
              </div>
            ) : (
              <div className='editor-empty-preview'>
                <div style={{ fontSize: 34 }}>🎬</div>
                <div style={{ fontWeight: 800 }}>Preview cut not ready</div>
                <div className='tiny' style={{ maxWidth: 320, textAlign: 'center' }}>
                  {hasSource
                    ? 'Create a clean low-resolution cut of this clip to preview and edit it.'
                    : 'The source video was removed from storage. Upload the video again before preparing the editor preview.'}
                </div>
                {hasSource && <button className='btn small' onClick={prepareRaw} disabled={!!busy}>Prepare editor</button>}
              </div>
            )}
          </div>

          <div className='editor-section'>
            <div className='section-head'>
              <h3 className='section-title' style={{ fontSize: 15, margin: 0 }}>Trim & timeline</h3>
              <span className='tiny'>Original {clock(plan.trim.originalStart)} – {clock(plan.trim.originalEnd)}</span>
            </div>
            <div className='editor-timeline'>
              <input type='range' min={tlMin} max={tlMax} step='0.1' value={plan.trim.start} onChange={(e) => setTrim('start', e.target.value)} aria-label='Trim start' />
              <div className='timeline-track'>
                <div className='timeline-fill' style={{ left: left + '%', width: width + '%' }} />
              </div>
              <input type='range' min={tlMin} max={tlMax} step='0.1' value={plan.trim.end} onChange={(e) => setTrim('end', e.target.value)} aria-label='Trim end' />
              <div className='tiny' style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{clock(tlMin)}</span><span>Selected {clock(plan.trim.start)} – {clock(plan.trim.end)}</span><span>{clock(tlMax)}</span>
              </div>
            </div>
            <NudgeRow label='Start' min={hasSource ? 0 : plan.trim.originalStart} max={plan.trim.end - 0.1} value={plan.trim.start} onChange={(v) => setTrim('start', v)} />
            <NudgeRow label='End' min={plan.trim.start + 0.1} max={hasSource ? plan.trim.originalEnd + 60 : plan.trim.originalEnd} value={plan.trim.end} onChange={(v) => setTrim('end', v)} />
            {needsReprepare && (
              <div className='warn'>
                The preview cut covers {clock(rawRange.start)} – {clock(rawRange.end)}. Update it to preview this trim.
                {hasSource ? <button className='btn ghost small' style={{ marginLeft: 8 }} onClick={prepareRaw} disabled={!!busy}>Update preview cut</button> : ' Source extension is not available.'}
              </div>
            )}
          </div>

          {(jobInfo || busy) && <div className='editor-job'>{busyLabel}{jobInfo?.stage ? ' · ' + jobInfo.stage : ''}{jobInfo?.progress ? ' · ' + Math.round(jobInfo.progress) + '%' : ''}</div>}
        </div>

        <div className='editor-right'>
          <div className='editor-section'>
            <div className='section-head'>
              <h3 className='section-title' style={{ fontSize: 15, margin: 0 }}>Title / hook</h3>
              <label className='switch'><input type='checkbox' checked={plan.title.enabled} onChange={(e) => setPlan({...plan, title: {...plan.title, enabled: e.target.checked}})} /><span className='slider' /></label>
            </div>
            <textarea rows={2} maxLength={300} value={plan.title.text} onChange={(e) => setPlan({...plan, title: {...plan.title, text: e.target.value}})} aria-label='Title text' placeholder='Hook text (optional)' />
            <div className='field-grid'>
              <div><label>Duration</label><select value={plan.title.duration} onChange={(e) => setPlan({...plan, title: {...plan.title, duration: e.target.value}})}>{TITLE_DURATIONS.map((v) => <option key={v} value={v}>{TITLE_DURATION_LABELS[v]}</option>)}</select></div>
              <div><label>Position</label><select value={plan.title.position} onChange={(e) => setPlan({...plan, title: {...plan.title, position: e.target.value}})}>{TITLE_POSITIONS.map((v) => <option key={v} value={v}>{TITLE_POSITION_LABELS[v]}</option>)}</select></div>
              <div><label>Style</label><select value={plan.title.style} onChange={(e) => setPlan({...plan, title: {...plan.title, style: e.target.value}})}>{TITLE_STYLES.map((v) => <option key={v} value={v}>{TITLE_STYLE_LABELS[v]}</option>)}</select></div>
            </div>
          </div>

          <div className='editor-section'>
            <h3 className='section-title' style={{ fontSize: 15 }}>Caption style</h3>
            <div className='field-grid'>
              <div><label>Preset</label><select value={plan.captions.preset} onChange={(e) => setPlan({...plan, captions: {...plan.captions, preset: e.target.value}})}>{CAPTION_PRESETS.map((v) => <option key={v} value={v}>{PRESET_LABELS[v] || v}</option>)}</select></div>
              <div><label>Size</label><select value={plan.captions.size} onChange={(e) => setPlan({...plan, captions: {...plan.captions, size: e.target.value}})}>{CAPTION_SIZE_IDS.map((v) => <option key={v} value={v}>{SIZE_LABELS[v]}</option>)}</select></div>
              <div><label>Font</label><select value={plan.captions.font} onChange={(e) => setPlan({...plan, captions: {...plan.captions, font: e.target.value}})}>{CAPTION_FONTS.map((v) => <option key={v} value={v}>{FONT_LABELS[v]}</option>)}</select></div>
              <div><label>Anchor</label><select value={plan.captions.anchor} onChange={(e) => setPlan({...plan, captions: {...plan.captions, anchor: e.target.value}})}>{CAPTION_ANCHORS.map((v) => <option key={v} value={v}>{v === 'video' ? 'Visible video' : 'Full canvas'}</option>)}</select></div>
            </div>
            <label style={{ marginTop: 10 }}>Vertical position: {Math.round(plan.captions.positionY)}% from top</label>
            <input type='range' min='5' max='95' step='1' value={plan.captions.positionY} onChange={(e) => setPlan({...plan, captions: {...plan.captions, positionY: Number(e.target.value)}})} aria-label='Caption vertical position' />
            <div className='seg' style={{ marginTop: 4 }}>
              {CAPTION_Y_PRESETS.map((p) => (
                <button key={p.id} className={Number(plan.captions.positionY) === p.value ? 'active' : ''} onClick={() => setPlan({...plan, captions: {...plan.captions, positionY: p.value}})}>{p.label} {p.value}</button>
              ))}
            </div>
          </div>

          <div className='editor-section'>
            <div className='section-head'>
              <h3 className='section-title' style={{ fontSize: 15, margin: 0 }}>Caption words & lines</h3>
              <span className='tiny'>{plan.words.length} words · {plan.lines.length} lines</span>
            </div>
            <p className='tiny' style={{ marginTop: 0 }}>Edit the text freely. Timing stays with each word. Split a line after a word, merge lines, or reorder them.</p>
            <div className='editor-lines'>
              {plan.lines.map((line, li) => {
                const first = plan.words[line[0]];
                const last = plan.words[line[line.length - 1]];
                return (
                  <div key={li} className='editor-line'>
                    <div className='editor-line-head'>
                      <span style={{ fontWeight: 800 }}>Line {li + 1}</span>
                      <span className='tiny'>{first ? clock(first.s - plan.trim.start) : '0:00.0'} – {last ? clock(last.e - plan.trim.start) : '0:00.0'}</span>
                      <span className='editor-line-tools'>
                        <button className='btn ghost small' onClick={() => moveLine(li, -1)} disabled={li === 0} title='Move line up'>↑</button>
                        <button className='btn ghost small' onClick={() => moveLine(li, 1)} disabled={li === plan.lines.length - 1} title='Move line down'>↓</button>
                        <button className='btn ghost small' onClick={() => mergeLine(li)} disabled={li === plan.lines.length - 1}>Merge down</button>
                      </span>
                    </div>
                    <div className='editor-words'>
                      {line.map((idx, pos) => (
                        <div key={idx} className='editor-word'>
                          <input value={plan.words[idx]?.w || ''} onChange={(e) => setWordText(idx, e.target.value)} aria-label={'Word ' + (idx + 1)} />
                          {pos < line.length - 1 && <button className='editor-word-split' onClick={() => splitLine(li, idx)} title='Split line after this word'>↵</button>}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className='row' style={{ marginTop: 10 }}>
              <select style={{ flex: '1 1 160px' }} value={translateLang} onChange={(e) => setTranslateLang(e.target.value)} aria-label='Translate captions to'>
                {TRANSLATE_LANGUAGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <button className='btn ghost small' onClick={translate} disabled={!!busy || !plan.words.length}>Translate captions</button>
              {plan.translationOriginalWords ? <button className='btn ghost small' onClick={translate} disabled={!!busy}>Re-translate</button> : null}
            </div>
            <div className='tiny' style={{ marginTop: 6 }}>
              Captions: {TRANSLATE_LANGUAGES.find(([id]) => id === String(plan.captions.language))?.[1] || plan.captions.language || 'original'}
              {plan.translationOriginalWords ? ` (translated from ${TRANSLATE_LANGUAGES.find(([id]) => id === String(plan.captions.translatedFrom))?.[1] || plan.captions.translatedFrom || 'original'})` : ''}
            </div>
          </div>

          <div className='editor-section'>
            <h3 className='section-title' style={{ fontSize: 15 }}>Format & engine</h3>
            <div className='format-grid'>
              {EDITOR_FORMATS.map((f) => <button key={f} className={'format-card' + (plan.format === f ? ' active' : '')} onClick={() => setFormat(f)}>{f}</button>)}
            </div>
            <div className='seg' style={{ marginTop: 10 }}>
              <button className={plan.engine === 'ffmpeg' ? 'active' : ''} onClick={() => setPlan({...plan, engine: 'ffmpeg'})}>Fast (FFmpeg)</button>
              <button className={plan.engine === 'remotion' ? 'active' : ''} onClick={() => setPlan({...plan, engine: 'remotion'})}>Animated (Remotion)</button>
            </div>
            <p className='tiny' style={{ marginBottom: 0 }}>Estimated render: {formatEstimate(estimateSeconds)}. Sandbox jobs stop at 45 minutes; shorter clips or Fast are safer.</p>
          </div>

          {plan.engine === 'remotion' ? (
            <PresenterOptions
              presenter={plan.presenter}
              setPresenter={setPresenter}
              format={plan.format}
              durationSeconds={plan.trim.end - plan.trim.start}
              language={plan.captions.language}
              compact
            />
          ) : (
            <div className='editor-section'>
              <p className='tiny' style={{ margin: 0 }}>The AI presenter is available with the Animated (Remotion) engine. Switch the engine above to add one.</p>
            </div>
          )}
        </div>
      </div>

      <div className='editor-foot'>
        <div className='editor-foot-msg'>
          {error && <span className='err'>{error}</span>}
          {!error && msg && <span className='ok'>{msg}</span>}
          {!error && !msg && <span className='tiny'>Only this clip is changed. The old file stays until the new one is verified.</span>}
        </div>
        <div className='editor-foot-actions'>
          <button className='btn ghost small' onClick={resetPlan} disabled={!!busy}>Reset</button>
          <button className='btn ghost small' onClick={saveDraft} disabled={!!busy}>Save draft</button>
          <button className='btn small' onClick={regenerate} disabled={!!busy || !hasSource}>{busy === 'render' ? 'Rendering...' : 'Regenerate clip'}</button>
        </div>
      </div>
    </div>
  );
}

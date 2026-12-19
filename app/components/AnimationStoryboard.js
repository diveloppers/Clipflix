'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import dynamic from 'next/dynamic';
import {supabase} from '../../lib/supabase';

// The Remotion Player is only loaded when the storyboard is actually open.
const AnimationPreview = dynamic(() => import('./AnimationPreview'), {
  ssr: false,
  loading: () => <div className='tiny' style={{textAlign: 'center', padding: 18}}>Loading preview…</div>,
});
import {
  POSES, EMOTIONS, BACKGROUNDS, PROPS, CAMERA_MOVES, TRANSITIONS,
  STICKMAN_CHARACTERS, CARTOON_CHARACTERS, HAND_DRAWN_TYPES, OVERVIEW_TYPES,
  STICKERS, BUBBLE_TYPES, EVIDENCE_TYPES, CROWD_MOODS, CHAPTER_DESIGNS,
  MUSIC_MOODS, WORLD_REGIONS,
} from '../../remotion/animation/vocab.mjs';
import {estimateAnimationRenderSeconds, sceneDurations, estimateVoiceChars} from '../../lib/animationPlan.mjs';
import {formatEstimate} from '../../lib/remotionOptions.mjs';

function publicClipUrl(path) {
  if (!path) return '';
  try { return supabase.storage.from('clips').getPublicUrl(path).data?.publicUrl || ''; } catch { return ''; }
}

// Auto-growing narration textarea: grows with its content, never scrolls the
// user's text away on a phone.
function AutoTextarea({value, onChange, placeholder, minRows = 2, ...rest}) {
  const ref = useRef(null);
  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(44, el.scrollHeight) + 'px';
  };
  useEffect(resize, [value]);
  return (
    <textarea
      ref={ref}
      rows={minRows}
      value={value}
      placeholder={placeholder}
      onChange={(e) => { onChange(e.target.value); resize(); }}
      {...rest}
    />
  );
}

function Field({label, children}) {
  return (
    <div className='scene-field'>
      <label className='scene-label'>{label}</label>
      {children}
    </div>
  );
}

// Full storyboard review + editor for Animation Studio projects.
export default function AnimationStoryboard({project, busy, onStart, onReload, showToast, onOpenVoice, onAddSfx, voiceStatus = 'none', voiceName = ''}) {
  const storyboard = project?.storyboard && typeof project.storyboard === 'object' ? project.storyboard : {};
  const options = project?.options && typeof project.options === 'object' ? project.options : {};
  const animation = options.animation && typeof options.animation === 'object' ? options.animation : {};
  const style = animation.style || storyboard?.meta?.style || 'stickman';
  const format = animation.format || storyboard?.meta?.format || '9:16';
  const theme = animation.theme || 'light';
  const accents = Array.isArray(animation.accents) ? animation.accents : [];
  const captions = animation.captions && typeof animation.captions === 'object' ? animation.captions : {};
  const [scenes, setScenes] = useState(Array.isArray(storyboard.scenes) ? storyboard.scenes : []);
  const [saving, setSaving] = useState(false);
  const [regenBusy, setRegenBusy] = useState(-1);
  const [instructions, setInstructions] = useState({});
  const [expanded, setExpanded] = useState(true);
  const [openPreview, setOpenPreview] = useState(0);
  const [music, setMusic] = useState(() => ({
    enabled: true, mood: 'calm', volume: 0.22, uploadPath: '', rightsConfirmed: false,
    ...(animation.music && typeof animation.music === 'object' ? animation.music : {}),
  }));

  useEffect(() => { setScenes(Array.isArray(storyboard.scenes) ? storyboard.scenes : []); }, [project?.id, storyboard.scenes]);

  const characters = style === 'cartoon' ? CARTOON_CHARACTERS : STICKMAN_CHARACTERS;
  const durations = useMemo(() => sceneDurations({scenes}), [scenes]);
  const estimate = useMemo(() => estimateAnimationRenderSeconds({scenes, style, format}, {style, format, durations}), [scenes, style, format, durations]);
  const voiceChars = useMemo(() => estimateVoiceChars({scenes}), [scenes]);
  const threeD = style === '3d';

  async function saveScenes(next, message = '') {
    setSaving(true);
    try {
      const sbDoc = {...storyboard, scenes: next};
      const {error} = await supabase.from('projects').update({storyboard: sbDoc, error: null}).eq('id', project.id);
      if (error) throw error;
      setScenes(next);
      if (message) showToast(message);
      if (onReload) await onReload();
    } catch (e) {
      showToast('Save failed: ' + ((e && e.message) || String(e)));
    }
    setSaving(false);
  }

  function updateLocal(i, patch) {
    setScenes((cur) => cur.map((s, idx) => idx === i ? {...s, ...patch} : s));
  }

  async function saveMusic(next) {
    setSaving(true);
    try {
      const opts = {...options, animation: {...animation, music: next}};
      const {error} = await supabase.from('projects').update({options: opts, error: null}).eq('id', project.id);
      if (error) throw error;
      setMusic(next);
      showToast('Music settings saved');
      if (onReload) await onReload();
    } catch (e) {
      showToast('Save failed: ' + ((e && e.message) || String(e)));
    }
    setSaving(false);
  }

  async function uploadMusic(file) {
    if (!file) return;
    try {
      const {data: {user}} = await supabase.auth.getUser();
      const safeName = String(file.name || 'track').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-80);
      const path = `${user.id}/${project.id}/animation/music/${Date.now()}_${safeName}`;
      const {error} = await supabase.storage.from('clips').upload(path, file, {upsert: true, contentType: file.type || 'audio/mpeg'});
      if (error) throw error;
      await saveMusic({...music, enabled: true, uploadPath: path});
    } catch (e) {
      showToast('Upload failed: ' + ((e && e.message) || String(e)));
    }
  }

  function updateCharacter(i, ci, patch) {
    setScenes((cur) => cur.map((s, idx) => {
      if (idx !== i) return s;
      const chars = Array.isArray(s.characters) ? s.characters.map((c, k) => k === ci ? {...c, ...patch} : c) : [];
      return {...s, characters: chars};
    }));
  }

  function updateProp(i, pi, value) {
    setScenes((cur) => cur.map((s, idx) => {
      if (idx !== i) return s;
      const props = [...(s.props || [])];
      if (value) props[pi] = value; else props.splice(pi, 1);
      return {...s, props: props.filter(Boolean)};
    }));
  }

  // Visual pack v2: each control edits the first entry of its list (or turns
  // the element off when the blank option is picked).
  function updateV2(i, key, value, make) {
    setScenes((cur) => cur.map((s, idx) => {
      if (idx !== i) return s;
      if (!value) return {...s, [key]: Array.isArray(s[key]) ? [] : (key === 'crowd' || key === 'chapter' || key === 'overview' || key === 'lowerThird' ? null : s[key])};
      if (Array.isArray(s[key])) {
        const list = [...s[key]];
        list[0] = make ? make(value) : value;
        return {...s, [key]: list};
      }
      return {...s, [key]: make ? make(value) : value};
    }));
  }

  function moveScene(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= scenes.length) return;
    const n = [...scenes];
    [n[i], n[j]] = [n[j], n[i]];
    saveScenes(n, dir < 0 ? 'Moved up' : 'Moved down');
  }

  async function regenScene(i) {
    setRegenBusy(i);
    try {
      const {data: {session}} = await supabase.auth.getSession();
      const r = await fetch('/api/animation/plan', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (session?.access_token || '')},
        body: JSON.stringify({projectId: project.id, mode: 'scene', sceneIndex: i, instruction: instructions[i] || ''}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not regenerate the scene');
      showToast('Scene regenerated');
      if (onReload) await onReload();
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
    setRegenBusy(-1);
  }

  async function startRender() {
    try {
      const opts = {...options, animationRender: {kind: 'animation'}};
      await supabase.from('projects').update({options: opts, error: null}).eq('id', project.id);
      await onStart('render_animation');
    } catch (e) {
      showToast((e && e.message) || String(e));
    }
  }

  if (!expanded) {
    return (
      <div className='card'>
        <div className='row' style={{justifyContent: 'space-between'}}>
          <div style={{minWidth: 0}}>
            <h2 className='section-title' style={{marginBottom: 4}}>Animation storyboard</h2>
            <p className='muted' style={{margin: 0}}>{scenes.length} scene{scenes.length === 1 ? '' : 's'} ready for review.</p>
          </div>
          <button className='btn ghost small' onClick={() => setExpanded(true)}>Open storyboard</button>
        </div>
      </div>
    );
  }

  const previewScene = scenes[openPreview] || scenes[0] || null;
  const previewAudio = publicClipUrl(previewScene?.mix_path || previewScene?.audio_path);
  // Memoized so unrelated state (menus, saving flags) does not rebuild the plan.
  const previewPlan = useMemo(() => ({...storyboard, style, format, scenes}), [storyboard, style, format, scenes]);

  return (
    <div className='card storyboard-editor'>
      <button type='button' className='back-btn' onClick={() => setExpanded(false)}>← Back</button>
      <div className='storyboard-head'>
        <div style={{minWidth: 0}}>
          <h2 className='section-title' style={{marginBottom: 4}}>Animation storyboard</h2>
          <p className='muted' style={{marginTop: 0}}>Edit the drawn scenes, preview for free, then voice and render. The AI only fills fixed ids.</p>
        </div>
        <button className='btn ghost small' onClick={() => saveScenes([...scenes, {id: 's' + Date.now(), narration: 'New scene narration...', background: 'whiteboard', characters: [{character: characters[0].id, pose: 'talk', emotion: 'neutral', actions: []}], props: [], camera: 'static', text: [], chart: null, callouts: [], handDrawn: [], overview: null, stickers: [], bubbles: [], evidence: [], chapter: null, lowerThird: null, crowd: null, beats: [], holdSeconds: 0, transition: 'fade', sfx: [], mood: 'neutral'}], 'Scene added')} disabled={saving || busy}>+ Add scene</button>
      </div>

      <div className='storyboard-list'>
        {scenes.map((scene, i) => {
          const char = scene.characters?.[0] || {};
          const isPreview = openPreview === i;
          return (
            <div key={scene.id || i} className={'scene-card scene-card-v2' + (scenes.length > 8 ? ' scene-virtual' : '')}>
              <div className='scene-head-v2'>
                <div className='scene-head-main'>
                  <span className='scene-number'>Scene {i + 1}</span>
                  <span className='pill scene-duration'>{durations[i] ? `${durations[i].toFixed(1)}s` : '—'}</span>
                </div>
                <div className='scene-head-actions'>
                  <button type='button' className='icon-btn' aria-label={`Move scene ${i + 1} up`} title='Move up' onClick={() => moveScene(i, -1)} disabled={saving || busy || i === 0}>↑</button>
                  <button type='button' className='icon-btn' aria-label={`Move scene ${i + 1} down`} title='Move down' onClick={() => moveScene(i, 1)} disabled={saving || busy || i === scenes.length - 1}>↓</button>
                  <button type='button' className='icon-btn danger' aria-label={`Delete scene ${i + 1}`} title='Delete' onClick={() => saveScenes(scenes.filter((_, k) => k !== i), 'Scene deleted')} disabled={saving || busy || scenes.length <= 1}>✕</button>
                </div>
              </div>

              {isPreview && previewScene ? (
                <div className='scene-preview-block'>
                  <AnimationPreview
                    plan={previewPlan}
                    scene={previewScene}
                    narrationUrl={previewAudio}
                    wordTimings={previewScene?.word_timings || []}
                    theme={theme}
                    accents={accents}
                    captionStyle={captions.style || 'pop'}
                    captionSize={captions.size || 'large'}
                    captionPosition={captions.position || 'lower'}
                    showCaptions={captions.enabled !== false}
                  />
                </div>
              ) : null}

              <div className='scene-fields'>
                <Field label='Narration'>
                  <AutoTextarea value={scene.narration || ''} onChange={(v) => updateLocal(i, {narration: v})} placeholder='What should the narrator say?' />
                </Field>
                <Field label='Character'>
                  <select value={char.character || characters[0].id} onChange={(e) => updateCharacter(i, 0, {character: e.target.value})}>
                    {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label='Pose'>
                  <select value={char.pose || 'idle'} onChange={(e) => updateCharacter(i, 0, {pose: e.target.value})}>
                    {POSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Emotion'>
                  <select value={char.emotion || 'neutral'} onChange={(e) => updateCharacter(i, 0, {emotion: e.target.value})}>
                    {EMOTIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Background'>
                  <select value={scene.background || 'whiteboard'} onChange={(e) => updateLocal(i, {background: e.target.value})}>
                    {BACKGROUNDS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Camera'>
                  <select value={scene.camera || 'static'} onChange={(e) => updateLocal(i, {camera: e.target.value})}>
                    {CAMERA_MOVES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Transition'>
                  <select value={scene.transition || 'fade'} onChange={(e) => updateLocal(i, {transition: e.target.value})}>
                    {TRANSITIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                {[0, 1, 2].map((pi) => (
                  <Field key={pi} label={pi === 0 ? 'Props (up to 3)' : 'Prop ' + (pi + 1)}>
                    <select value={scene.props?.[pi] || ''} onChange={(e) => updateProp(i, pi, e.target.value)}>
                      <option value=''>No prop</option>
                      {PROPS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Field>
                ))}
                <Field label='Hand drawn mark'>
                  <select value={scene.handDrawn?.[0]?.type || ''} onChange={(e) => updateV2(i, 'handDrawn', e.target.value, (v) => ({type: v, text: '', x: 0.5, y: 0.55}))}>
                    <option value=''>None</option>
                    {HAND_DRAWN_TYPES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Overview shot'>
                  <select value={scene.overview?.type || ''} onChange={(e) => updateV2(i, 'overview', e.target.value, (v) => ({type: v, region: 'europe', title: '', events: []}))}>
                    <option value=''>None</option>
                    {OVERVIEW_TYPES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                {scene.overview ? (
                  <Field label='Map region'>
                    <select value={scene.overview.region || 'europe'} onChange={(e) => updateV2(i, 'overview', scene.overview.type, (v) => ({...scene.overview, region: e.target.value}))}>
                      {WORLD_REGIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Field>
                ) : null}
                <Field label='Pop-up sticker'>
                  <select value={scene.stickers?.[0]?.id || ''} onChange={(e) => updateV2(i, 'stickers', e.target.value, (v) => ({id: v, x: 0.8, y: 0.3, attachTo: '', at: 0.5, duration: 2}))}>
                    <option value=''>None</option>
                    {STICKERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Bubble / caption'>
                  <select value={scene.bubbles?.[0]?.type || ''} onChange={(e) => updateV2(i, 'bubbles', e.target.value, (v) => ({type: v, character: char.character || '', text: '', style: 'bar'}))}>
                    <option value=''>None</option>
                    {BUBBLE_TYPES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Evidence card'>
                  <select value={scene.evidence?.[0]?.type || ''} onChange={(e) => updateV2(i, 'evidence', e.target.value, (v) => ({type: v, title: '', lines: []}))}>
                    <option value=''>None</option>
                    {EVIDENCE_TYPES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                <Field label='Crowd mood'>
                  <select value={scene.crowd?.mood || ''} onChange={(e) => updateV2(i, 'crowd', e.target.value, (v) => ({count: scene.crowd?.count || 8, mood: v, style: 'stickman'}))}>
                    <option value=''>None</option>
                    {CROWD_MOODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
                {scene.crowd ? (
                  <Field label='Crowd size (3-30)'>
                    <input type='number' min={3} max={30} value={scene.crowd.count || 8} onChange={(e) => updateV2(i, 'crowd', scene.crowd.mood, (v) => ({...scene.crowd, count: Math.max(3, Math.min(30, Number(e.target.value) || 8))}))} />
                  </Field>
                ) : null}
                <Field label='Chapter card'>
                  <select value={scene.chapter?.design || ''} onChange={(e) => updateV2(i, 'chapter', e.target.value, (v) => ({number: i + 1, title: '', subtitle: '', design: v, progress: true}))}>
                    <option value=''>None</option>
                    {CHAPTER_DESIGNS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </Field>
              </div>

              <div className='ai-instruction'>
                <label className='scene-label' htmlFor={`scene-instruction-${i}`}>AI instruction for this scene (optional)</label>
                <input id={`scene-instruction-${i}`} placeholder='e.g. make it shorter and more visual' value={instructions[i] || ''} onChange={(e) => setInstructions((cur) => ({...cur, [i]: e.target.value}))} />
                <button className='btn ghost small' onClick={() => regenScene(i)} disabled={regenBusy === i || busy}>{regenBusy === i ? 'Working...' : 'Regenerate scene'}</button>
              </div>

              <div className='scene-actions'>
                <button className='btn ghost small' onClick={() => setOpenPreview(isPreview ? -1 : i)}>{isPreview ? 'Hide preview' : 'Preview'}</button>
                <button className='btn ghost small' onClick={() => saveScenes(scenes, 'Scene saved')} disabled={saving || busy}>{saving ? 'Saving...' : 'Save changes'}</button>
              </div>
            </div>
          );
        })}
      </div>

      <div className='storyboard-summary'>
        <h3 className='section-title' style={{marginBottom: 8}}>Summary</h3>
        <div className='summary-row'><span>Estimated render</span><b>{formatEstimate(estimate)}{threeD ? ' (3D beta)' : ''}</b></div>
        <div className='summary-row'><span>ElevenLabs characters</span><b>{voiceChars.toLocaleString()}</b></div>
        <div className='summary-row'><span>Voice</span><b>{voiceStatus === 'voiced' ? `Added${voiceName ? ' · ' + voiceName : ''}` : (voiceStatus === 'failed' ? 'Not added (see banner)' : 'Not added')}</b></div>
        <div className='summary-row'><span>Scenes</span><b>{scenes.length}</b></div>
        <div className='music-box' style={{marginTop: 10, borderTop: '1px solid rgba(127,127,127,.25)', paddingTop: 10}}>
          <div className='summary-row'><span>Background music</span><b>{music.enabled ? (music.uploadPath ? 'My track' : (MUSIC_MOODS.find((m) => m.id === music.mood)?.label || 'Calm')) : 'Off'}</b></div>
          <div className='scene-field' style={{marginTop: 6}}>
            <label className='scene-label'>Mood (original, generated music)</label>
            <select value={music.mood || 'calm'} disabled={!music.enabled || Boolean(music.uploadPath)} onChange={(e) => saveMusic({...music, mood: e.target.value})}>
              {MUSIC_MOODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </div>
          <div className='scene-field'>
            <label className='scene-label'>Volume · {Math.round((music.volume ?? 0.22) * 100)}%</label>
            <input type='range' className='music-range' min={0} max={1} step={0.05} value={music.volume ?? 0.22} disabled={!music.enabled} onChange={(e) => setMusic((m) => ({...m, volume: Number(e.target.value)}))} onMouseUp={(e) => saveMusic({...music, volume: Number(e.target.value)})} onTouchEnd={(e) => saveMusic({...music, volume: Number(e.target.value)})} />
          </div>
          <button type='button' className='btn ghost small' aria-pressed={!music.enabled} onClick={() => saveMusic({...music, enabled: !music.enabled})}>
            {music.enabled ? 'Music on · tap to turn off' : 'Music off · tap to turn on'}
          </button>
          <div className='scene-field'>
            <label className='scene-label'>Use my own track</label>
            <input type='file' accept='audio/*' onChange={(e) => uploadMusic(e.target.files && e.target.files[0])} />
            {music.uploadPath ? <button type='button' className='btn ghost small' onClick={() => saveMusic({...music, uploadPath: ''})}>Use generated music instead</button> : null}
          </div>
          <button type='button' className='btn ghost small' aria-pressed={Boolean(music.rightsConfirmed)} onClick={() => saveMusic({...music, rightsConfirmed: !music.rightsConfirmed})}>
            {music.rightsConfirmed ? '✓ I have the rights' : 'I have the rights to this track'}
          </button>
        </div>
        <p className='tiny' style={{marginTop: 8, marginBottom: 0, color: '#f6c36a'}}>Drawn 2D animation, not AI generated video.</p>
        <p className='tiny' style={{marginTop: 6, marginBottom: 0}}>Render limit: 180 seconds per animation. If it fails, one retry runs at 720p; the storyboard and preview are always kept.</p>
      </div>

      <div className='storyboard-actionbar'>
        <button className='btn' onClick={() => saveScenes(scenes).then(() => startRender())} disabled={busy || saving}>Render animation</button>
        <button className='btn ghost' onClick={() => { if (onOpenVoice) onOpenVoice(); }} disabled={busy || saving}>Add voice</button>
        <button className='btn ghost' onClick={() => { if (onAddSfx) onAddSfx(); }} disabled={busy || saving}>Add sound effects</button>
      </div>
    </div>
  );
}

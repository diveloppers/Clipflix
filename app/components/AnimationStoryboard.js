'use client';

import {useEffect, useMemo, useState} from 'react';
import {supabase} from '../../lib/supabase';
import AnimationPreview from './AnimationPreview';
import {
  POSES, EMOTIONS, BACKGROUNDS, PROPS, CAMERA_MOVES, TRANSITIONS,
  STICKMAN_CHARACTERS, CARTOON_CHARACTERS,
} from '../../remotion/animation/vocab.mjs';
import {estimateAnimationRenderSeconds, sceneDurations, estimateVoiceChars} from '../../lib/animationPlan.mjs';
import {formatEstimate} from '../../lib/remotionOptions.mjs';

function publicClipUrl(path) {
  if (!path) return '';
  try { return supabase.storage.from('clips').getPublicUrl(path).data?.publicUrl || ''; } catch { return ''; }
}

// Full storyboard review + editor for Animation Studio projects.
export default function AnimationStoryboard({project, busy, onStart, onReload, showToast}) {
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
        <div style={{display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', flexWrap: 'wrap'}}>
          <div>
            <h2 className='section-title' style={{marginBottom: 4}}>Animation storyboard</h2>
            <p className='muted' style={{margin: 0}}>{scenes.length} scene{scenes.length === 1 ? '' : 's'} ready for review.</p>
          </div>
          <button className='btn ghost small' onClick={() => setExpanded(true)}>Open storyboard</button>
        </div>
      </div>
    );
  }

  const previewScene = scenes[openPreview] || scenes[0] || null;
  const previewId = previewScene?.id || 's1';
  const previewAudio = publicClipUrl(previewScene?.mix_path || previewScene?.audio_path);

  return (
    <div className='card'>
      <button type='button' className='back-btn' onClick={() => setExpanded(false)}>← Back</button>
      <div style={{display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap'}}>
        <div>
          <h2 className='section-title' style={{marginBottom: 4}}>Animation storyboard</h2>
          <p className='muted' style={{marginTop: 0}}>Edit the drawn scenes, preview for free, then voice and render. The AI only fills fixed ids.</p>
        </div>
        <div style={{display: 'flex', gap: 8, flexWrap: 'wrap'}}>
          <button className='btn ghost small' onClick={() => saveScenes([...scenes, {id: 's' + Date.now(), narration: 'New scene narration...', background: 'whiteboard', characters: [{character: characters[0].id, pose: 'talk', emotion: 'neutral', actions: []}], props: [], camera: 'static', text: [], chart: null, callouts: [], transition: 'fade', sfx: [], mood: 'neutral'}], 'Scene added')} disabled={saving || busy}>+ Add scene</button>
        </div>
      </div>

      <div style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(220px, 320px)', gap: 16, alignItems: 'start', marginTop: 12}}>
        <div style={{minWidth: 0}}>
          {scenes.map((scene, i) => {
            const char = scene.characters?.[0] || {};
            return (
              <div key={scene.id || i} className='scene-card' style={{marginBottom: 10}}>
                <div className='scene-body' style={{width: '100%'}}>
                  <div className='scene-head'>
                    <div style={{fontWeight: 800}}>Scene {i + 1}</div>
                    <div className='tiny'>{durations[i] ? `${durations[i].toFixed(1)}s` : ''}{openPreview === i ? ' · previewing' : ''}</div>
                  </div>
                  <label style={{marginTop: 0}}>Narration</label>
                  <textarea value={scene.narration || ''} onChange={(e) => updateLocal(i, {narration: e.target.value})} rows={2} style={{width: '100%', resize: 'vertical'}} />
                  <div className='field-grid' style={{marginTop: 8}}>
                    <div>
                      <label style={{marginTop: 0}}>Character</label>
                      <select value={char.character || characters[0].id} onChange={(e) => updateCharacter(i, 0, {character: e.target.value})}>
                        {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{marginTop: 0}}>Pose</label>
                      <select value={char.pose || 'idle'} onChange={(e) => updateCharacter(i, 0, {pose: e.target.value})}>
                        {POSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{marginTop: 0}}>Emotion</label>
                      <select value={char.emotion || 'neutral'} onChange={(e) => updateCharacter(i, 0, {emotion: e.target.value})}>
                        {EMOTIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{marginTop: 0}}>Background</label>
                      <select value={scene.background || 'whiteboard'} onChange={(e) => updateLocal(i, {background: e.target.value})}>
                        {BACKGROUNDS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{marginTop: 0}}>Camera</label>
                      <select value={scene.camera || 'static'} onChange={(e) => updateLocal(i, {camera: e.target.value})}>
                        {CAMERA_MOVES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={{marginTop: 0}}>Transition</label>
                      <select value={scene.transition || 'fade'} onChange={(e) => updateLocal(i, {transition: e.target.value})}>
                        {TRANSITIONS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    </div>
                  </div>
                  <label>Props (up to 3)</label>
                  <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                    {[0, 1, 2].map((pi) => (
                      <select key={pi} value={scene.props?.[pi] || ''} onChange={(e) => updateProp(i, pi, e.target.value)} style={{maxWidth: 160}}>
                        <option value=''>No prop</option>
                        {PROPS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                    ))}
                  </div>
                  <div style={{marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap'}}>
                    <input placeholder='AI instruction for this scene (optional)' value={instructions[i] || ''} onChange={(e) => setInstructions((cur) => ({...cur, [i]: e.target.value}))} style={{flex: 1, minWidth: 160}} />
                    <button className='btn ghost small' onClick={() => regenScene(i)} disabled={regenBusy === i || busy}>{regenBusy === i ? 'Working...' : 'Regenerate scene'}</button>
                  </div>
                  <div className='scene-actions' style={{marginTop: 8}}>
                    <button className='btn ghost small' onClick={() => setOpenPreview(i)}>Preview</button>
                    <button className='btn ghost small' onClick={() => saveScenes(scenes, 'Scene saved')} disabled={saving || busy}>{saving ? 'Saving...' : 'Save changes'}</button>
                    <button className='btn ghost small' onClick={() => saveScenes(scenes.filter((_, k) => k !== i), 'Scene deleted')} disabled={saving || busy || scenes.length <= 1}>Delete</button>
                    <button className='btn ghost small' onClick={() => { const n = [...scenes]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; saveScenes(n, 'Moved up'); }} disabled={saving || busy || i === 0}>↑</button>
                    <button className='btn ghost small' onClick={() => { const n = [...scenes]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; saveScenes(n, 'Moved down'); }} disabled={saving || busy || i === scenes.length - 1}>↓</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div style={{position: 'sticky', top: 10}}>
          <AnimationPreview
            plan={{...storyboard, style, format, scenes}}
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
          <div style={{marginTop: 10, padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12}}>
            <div className='tiny'>Estimated render: <b style={{color: '#ddd'}}>{formatEstimate(estimate)}</b>{threeD ? ' (3D beta)' : ''}</div>
            <div className='tiny' style={{marginTop: 4}}>ElevenLabs characters: <b style={{color: '#ddd'}}>{voiceChars.toLocaleString()}</b></div>
            <div className='tiny' style={{marginTop: 4, color: '#f6c36a'}}>Drawn 2D animation, not AI generated video.</div>
            <div style={{display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10}}>
              <button className='btn small' onClick={async () => { await saveScenes(scenes); await onStart('animation_voice'); }} disabled={busy || saving || voiceChars === 0}>Create voice &amp; effects</button>
              <button className='btn small' onClick={() => saveScenes(scenes).then(() => startRender())} disabled={busy || saving}>Render animation</button>
            </div>
            <p className='tiny' style={{marginTop: 8, marginBottom: 0}}>Render limit: 180 seconds per animation. If it fails, one retry runs at 720p; the storyboard and preview are always kept.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

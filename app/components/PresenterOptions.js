'use client';

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { removeBackgroundPixels } from '../../lib/avatarCutout.mjs';
import {
  PRESENTER_CHARACTERS,
  PRESENTER_CHARACTER_IDS,
  PRESENTER_MODES,
  PRESENTER_POSITION_LABELS,
  PRESENTER_POSITIONS,
  PRESENTER_SIZES,
  PRESENTER_TONE_LABELS,
  PRESENTER_TONES,
  PRESENTER_FREE_MONTHLY_CHARS,
  PRESENTER_MAX_SECONDS,
  estimateExplainerChars,
  explainerOverFreeLimit,
  maxExplainerWords,
} from '../../lib/presenter.mjs';

export default function PresenterOptions({
  presenter,
  setPresenter,
  format = '9:16',
  durationSeconds = 0,
  language = 'en',
  compact = false,
}) {
  const p = presenter || {};
  const [avatars, setAvatars] = useState([]);
  const [rights, setRights] = useState(!!(p.custom && p.custom.hasRights));
  const [uploadMsg, setUploadMsg] = useState('');
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || off) return;
        const { data } = await supabase.storage.from('clips').list(`${user.id}/avatars`, { limit: 100 });
        if (!off) setAvatars((data || []).filter((x) => x.name && /\.(png|jpe?g|webp|mp3)$/i.test(x.name)).map((x) => `${user.id}/avatars/${x.name}`));
      } catch { /* list is best effort */ }
    })();
    return () => { off = true; };
  }, [uploadMsg]);
  const dur = Math.max(0, Number(durationSeconds) || 0);
  const tooLong = dur > PRESENTER_MAX_SECONDS;
  const enabled = !!p.enabled && !tooLong;
  const update = (patch) => setPresenter && setPresenter((prev) => ({ ...(prev || {}), ...patch }));

  const uploadAvatar = async (file, kind) => {
    if (!file) return;
    if (!rights) {
      setUploadMsg('Tick the rights checkbox first: use only your own character.');
      return;
    }
    setUploading(true);
    setUploadMsg('');
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Sign in to upload a character.');
      let blob = file;
      let ext = (file.name.split('.').pop() || 'png').toLowerCase();
      let type = file.type || 'image/png';
      if (kind === 'main') {
        const bitmap = await createImageBitmap(file);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const cut = removeBackgroundPixels(img);
        const out = ctx.createImageData(canvas.width, canvas.height);
        out.data.set(cut.data);
        ctx.putImageData(out, 0, 0);
        blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        ext = 'png';
        type = 'image/png';
      }
      const path = `${user.id}/avatars/${Date.now()}_${kind}.${ext}`;
      const { error } = await supabase.storage.from('clips').upload(path, blob, { contentType: type, upsert: true });
      if (error) throw error;
      const custom = {
        ...(p.custom || {}),
        hasRights: true,
        ...(kind === 'main' ? { imageUrl: path } : kind === 'closed' ? { mouthClosedUrl: path } : { mouthOpenUrl: path }),
      };
      update({ character: 'custom', custom });
      setUploadMsg('Saved in Supabase Storage.');
    } catch (e) {
      setUploadMsg((e && e.message) || String(e));
    } finally {
      setUploading(false);
    }
  };
  const mode = p.mode === 'narrator' ? 'narrator' : 'explainer';
  const chars = estimateExplainerChars(dur, p.script || '');
  const overFree = explainerOverFreeLimit(chars);
  const maxWords = maxExplainerWords(dur);

  return (
    <div className='card soft' style={{ marginTop: 12, padding: compact ? 10 : 14 }}>
      <div className='toggle-row' style={{ paddingTop: 0, borderTop: 0 }}>
        <div>
          <div className='tlabel'>AI presenter</div>
          <div className='tdesc'>A cartoon character in the corner that explains the clip.</div>
        </div>
        <label className='switch'>
          <input type='checkbox' checked={enabled} disabled={tooLong} onChange={(e) => update({ enabled: e.target.checked })} />
          <span className='slider' />
        </label>
      </div>

      <p className='tiny' style={{ marginTop: 4, color: '#9ecbff' }}>
        A cartoon presenter animated by the voice. Not a photo realistic AI face.
      </p>
      {tooLong && (
        <div className='warn' style={{ marginTop: 6 }}>
          The AI presenter is only available for clips up to 3 minutes ({Math.round(dur)}s here). It is turned off for this project.
        </div>
      )}

      {enabled && (
        <>
          <div style={{ marginTop: 10 }}>
            <label style={{ marginTop: 0 }}>Character</label>
            <div className='seg' style={{ flexWrap: 'wrap' }}>
              {PRESENTER_CHARACTERS.map(([id, label]) => {
                const isCustom = id === 'custom';
                const customReady = !!(p.custom && (p.custom.imageUrl || p.custom.mouthClosedUrl));
                return (
                  <button
                    key={id}
                    type='button'
                    className={p.character === id ? 'active' : ''}
                    disabled={isCustom && !customReady}
                    title={isCustom && !customReady ? 'Upload your own character image first.' : label}
                    onClick={() => update({ character: id })}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className='field-grid' style={{ marginTop: 10 }}>
            <div>
              <label style={{ marginTop: 0 }}>Position</label>
              <select value={p.position || 'bottom-right'} onChange={(e) => update({ position: e.target.value })}>
                {PRESENTER_POSITIONS.map((v) => <option key={v} value={v}>{PRESENTER_POSITION_LABELS[v]}</option>)}
              </select>
            </div>
            <div>
              <label style={{ marginTop: 0 }}>Size</label>
              <select value={p.size || 'M'} onChange={(e) => update({ size: e.target.value })}>
                {PRESENTER_SIZES.map((v) => <option key={v} value={v}>{v === 'S' ? 'Small' : v === 'M' ? 'Medium' : 'Large'}</option>)}
              </select>
            </div>
            <div>
              <label style={{ marginTop: 0 }}>Mode</label>
              <select value={mode} onChange={(e) => update({ mode: e.target.value })}>
                {PRESENTER_MODES.map((v) => <option key={v} value={v}>{v === 'explainer' ? 'Explainer (new voice)' : 'Narrator (existing voice)'}</option>)}
              </select>
            </div>
            {mode === 'explainer' && (
              <div>
                <label style={{ marginTop: 0 }}>Tone</label>
                <select value={p.tone || 'simple'} onChange={(e) => update({ tone: e.target.value })}>
                  {PRESENTER_TONES.map((v) => <option key={v} value={v}>{PRESENTER_TONE_LABELS[v]}</option>)}
                </select>
              </div>
            )}
          </div>

          <p className='tiny' style={{ marginTop: 8 }}>
            Captions keep their own position. The layout engine moves the title and captions so they never overlap the presenter.
          </p>

          {mode === 'explainer' ? (
            <div style={{ marginTop: 10 }}>
              <label>Explainer script (editable)</label>
              <textarea
                rows={3}
                maxLength={1200}
                value={p.script || ''}
                onChange={(e) => update({ script: e.target.value })}
                placeholder={`Leave empty and the AI writes about ${maxWords} words from the transcript.`}
              />
              <div className='tiny' style={{ marginTop: 6 }}>
                Aim for about <b style={{ color: '#ddd' }}>{maxWords} words</b> (2.5 words per second). Estimated ElevenLabs characters: <b style={{ color: overFree ? '#f6c36a' : '#ddd' }}>{chars.toLocaleString()}</b>.
              </div>
              {overFree && (
                <div className='warn' style={{ marginTop: 6 }}>
                  This is over the ElevenLabs free plan limit (about {PRESENTER_FREE_MONTHLY_CHARS.toLocaleString()} characters/month). Check your plan or shorten the clip.
                </div>
              )}
              <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>
                The presenter speaks in the chosen voice (or Auto), the original audio is ducked to about 15%, and the commentary is shown as captions.
              </p>
              <div style={{ marginTop: 8 }}>
                <label>Original audio while the presenter speaks</label>
                <select
                  value={(p.duck && p.duck.muteDuringSpeech) ? 'pause' : 'duck'}
                  onChange={(e) => update({ duck: { ...(p.duck || {}), volume: 0.15, muteDuringSpeech: e.target.value === 'pause' } })}
                >
                  <option value='duck'>Duck to 15% (default)</option>
                  <option value='pause'>Pause (mute) while speaking</option>
                </select>
              </div>
            </div>
          ) : (
            <p className='tiny' style={{ marginTop: 10 }}>
              Narrator mode animates the character to the narration that already exists in this project. No extra ElevenLabs characters are used.
            </p>
          )}

          {p.character === 'custom' && (
            <div style={{ marginTop: 10, padding: 10, background: '#0d1117', border: '1px solid #263041', borderRadius: 10 }}>
              <div className='tlabel' style={{ marginBottom: 6 }}>Your own character</div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 0 }}>
                <input type='checkbox' checked={rights} onChange={(e) => setRights(e.target.checked)} />
                <span className='tiny'>I have the rights to use this character image.</span>
              </label>
              <div className='tiny' style={{ marginTop: 8 }}>Face image (the background is removed before upload):</div>
              <input type='file' accept='image/*' disabled={uploading || !rights} onChange={(e) => uploadAvatar(e.target.files && e.target.files[0], 'main')} style={{ marginTop: 4 }} />
              <div className='field-grid' style={{ marginTop: 8 }}>
                <div>
                  <label style={{ marginTop: 0 }}>Mouth closed (optional)</label>
                  <input type='file' accept='image/*' disabled={uploading || !rights} onChange={(e) => uploadAvatar(e.target.files && e.target.files[0], 'closed')} />
                </div>
                <div>
                  <label style={{ marginTop: 0 }}>Mouth open (optional)</label>
                  <input type='file' accept='image/*' disabled={uploading || !rights} onChange={(e) => uploadAvatar(e.target.files && e.target.files[0], 'open')} />
                </div>
              </div>
              {!!avatars.filter((a) => /\.(png|jpe?g|webp)$/i.test(a)).length && (
                <div style={{ marginTop: 8 }}>
                  <label style={{ marginTop: 0 }}>Saved in Supabase ({avatars.filter((a) => /\.(png|jpe?g|webp)$/i.test(a)).length})</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {avatars.filter((a) => /\.(png|jpe?g|webp)$/i.test(a)).slice(-8).map((a) => (
                      <button key={a} type='button' className='btn ghost small' title={a} onClick={() => update({ character: 'custom', custom: { ...(p.custom || {}), hasRights: true, imageUrl: a } })}>
                        {a.split('/').pop().slice(0, 18)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className='tiny' style={{ marginTop: 6 }}>
                {uploading ? 'Uploading...' : (uploadMsg || 'Use a picture of your own character. No real person likeness and no copyrighted characters.')}
              </div>
            </div>
          )}
          {Array.isArray(PRESENTER_CHARACTER_IDS) && !PRESENTER_CHARACTER_IDS.includes(p.character) ? (
            <div className='warn'>Unknown character, using the round mascot.</div>
          ) : null}
          <div className='tiny' style={{ marginTop: 8 }}>Preview format: {format} · language {language}</div>
        </>
      )}
    </div>
  );
}

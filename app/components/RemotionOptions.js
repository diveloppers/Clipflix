'use client';

import { useId } from 'react';
import dynamic from 'next/dynamic';
import {
  CAPTION_PRESETS,
  RENDER_THEME_OPTIONS,
  ANIMATION_TEMPLATES,
  estimateRemotionSeconds,
  estimateRemotionJobSeconds,
  formatEstimate,
} from '../../lib/remotionOptions.mjs';
import PresenterOptions from './PresenterOptions';

// The Player is fetched only when this component actually renders the
// animated preview, so the rest of the app stays light.
const RemotionPreview = dynamic(() => import('./RemotionPreview'), {
  ssr: false,
  loading: () => <div className='tiny' style={{ textAlign: 'center', padding: 18 }}>Loading preview...</div>,
});

export function remotionEstimateText({ durationSeconds, clipCount = 1, formats = 1 }) {
  const perClip = estimateRemotionSeconds(durationSeconds, formats);
  if (clipCount > 1) {
    const total = estimateRemotionJobSeconds(durationSeconds, formats, clipCount);
    return `${formatEstimate(perClip)} per clip · ${formatEstimate(total)} total for ${clipCount} clips`;
  }
  return formatEstimate(perClip);
}

export default function RemotionOptions({
  engine = 'ffmpeg',
  setEngine,
  template = 'clip_modern',
  setTemplate,
  captionPreset = 'pop',
  setCaptionPreset,
  theme = 'viral',
  setTheme,
  format = '9:16',
  captionSize = 'large',
  captionFont = 'anton',
  language = 'auto',
  estimateText = '',
  perClipText = '',
  animatedAvailable = true,
  disabledReason = '',
  showCaptionPreset = true,
  showCaptions = true,
  showPreview = true,
  templateOptions = ANIMATION_TEMPLATES,
  inputName,
  captionPositionY,
  captionAnchor = 'video',
  titleDuration = 'full',
  titlePosition = 'top',
  titleStyle = 'pill',
  presenter,
  setPresenter,
  durationSeconds = 0,
}) {
  const autoId = useId();
  const radioName = inputName || ('render-engine-' + autoId.replace(/:/g, ''));
  const effective = (animatedAvailable && engine === 'remotion') ? 'remotion' : 'ffmpeg';
  const animated = effective === 'remotion';
  const reason = !animatedAvailable ? (disabledReason || 'Animated rendering is not available for this output.') : '';

  return (
    <div style={{ marginTop: 12, padding: 12, background: '#101014', border: '1px solid #2a2a2f', borderRadius: 12 }}>
      <div className='tlabel' style={{ marginBottom: 8 }}>Render engine</div>
      <div className='choice-grid two'>
        <label className={'choice-card' + (effective === 'ffmpeg' ? ' active' : '')}>
          <input
            type='radio'
            name={radioName}
            checked={effective === 'ffmpeg'}
            onChange={() => setEngine && setEngine('ffmpeg')}
          />
          <div className='choice-body'>
            <div className='choice-title'>Fast (FFmpeg)</div>
            <div className='choice-desc'>Quickest, simple burned-in captions. Uses less cloud time.</div>
          </div>
        </label>
        <label className={'choice-card' + (animated ? ' active' : '')} style={!animatedAvailable ? { opacity: 0.55 } : undefined}>
          <input
            type='radio'
            name={radioName}
            checked={animated}
            disabled={!animatedAvailable}
            onChange={() => { if (animatedAvailable && setEngine) setEngine('remotion'); }}
          />
          <div className='choice-body'>
            <div className='choice-title'>Animated (Remotion)</div>
            <div className='choice-desc'>Animated captions, motion graphics, correct Arabic. Slower and uses more free sandbox time.</div>
          </div>
        </label>
      </div>
      {reason && <p className='tiny' style={{ marginTop: 8, marginBottom: 0, color: '#f6c36a' }}>{reason}</p>}

      {animated && (
        <div style={{ marginTop: 12 }}>
          <div className='field-grid' style={{ marginTop: 0 }}>
            <div>
              <label style={{ marginTop: 0 }}>Template</label>
              <select value={template} onChange={(e) => setTemplate && setTemplate(e.target.value)}>
                {templateOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            {showCaptionPreset && (
              <div>
                <label style={{ marginTop: 0 }}>Caption preset</label>
                <select value={captionPreset} onChange={(e) => setCaptionPreset && setCaptionPreset(e.target.value)}>
                  {CAPTION_PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
            )}
            <div>
              <label style={{ marginTop: 0 }}>Color theme</label>
              <select value={theme} onChange={(e) => setTheme && setTheme(e.target.value)}>
                {RENDER_THEME_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          {estimateText && (
            <div className='tiny' style={{ marginTop: 8 }}>
              Estimated animated render time: <b style={{ color: '#ddd' }}>{estimateText}</b>
              {perClipText ? ` · ${perClipText}` : ''}
            </div>
          )}
          <p className='tiny' style={{ marginTop: 4, marginBottom: 0 }}>
            The AI picks a style from your template choices and you can override it here. Animated rendering runs in a free Hobby sandbox and takes longer than FFmpeg.
          </p>
          {showPreview && (
            <div style={{ marginTop: 12 }}>
              <RemotionPreview
                format={format}
                captionPreset={captionPreset}
                captionSize={captionSize}
                theme={theme}
                font={captionFont}
                language={language}
                hookText='Your hook goes here'
                showHook
                showCaptions={showCaptions}
                captionPositionY={captionPositionY}
                captionAnchor={captionAnchor}
                titleDuration={titleDuration}
                titlePosition={titlePosition}
                titleStyle={titleStyle}
                presenter={presenter}
              />
            </div>
          )}
          {setPresenter && (
            <PresenterOptions
              presenter={presenter}
              setPresenter={setPresenter}
              format={format}
              durationSeconds={durationSeconds}
              language={language}
            />
          )}
        </div>
      )}
    </div>
  );
}

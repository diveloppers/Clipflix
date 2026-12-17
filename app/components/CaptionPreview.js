'use client';

import { useState } from 'react';
import { CAPTION_FONT_OPTIONS, captionFontCss, captionFontWeight, normalizeCaptionFont, resolvePreviewFont } from '../../lib/captionFonts';

export function CaptionPreview({ size, styleName, format, fontId = 'anton', sample }) {
  const fmt = format || '9:16';
  const spec = fmt === '16:9' ? { w: 1920, h: 1080, ar: '16 / 9' } : fmt === '1:1' ? { w: 1080, h: 1080, ar: '1 / 1' } : fmt === '4:5' ? { w: 1080, h: 1350, ar: '4 / 5' } : { w: 1080, h: 1920, ar: '9 / 16' };
  const portraitBase = { small: 72, medium: 96, large: 120, xl: 150 };
  const landscapeBase = { small: 48, medium: 64, large: 80, xl: 100 };
  const key = (size || 'large').toLowerCase();
  let px;
  if (spec.w > spec.h) {
    px = (landscapeBase[key] || 80) * (spec.h / 1080);
  } else {
    px = (portraitBase[key] || 120) * (spec.h / 1920);
    if (spec.w < 1080) px *= Math.pow(spec.w / 1080, 0.15);
  }
  px = Math.max(28, Math.round(px));
  const previewW = fmt === '16:9' ? 260 : 170;
  const scale = previewW / spec.w;
  const fontPx = Math.max(10, Math.round(px * scale));
  const marginBottom = Math.round(spec.h * (spec.h > spec.w ? 0.22 : (spec.w === spec.h ? 0.18 : 0.12)) * scale);
  const outline = Math.max(1, Math.round(fontPx * 0.08));
  const color = '#FFFFFF';
  const highlight = (styleName === 'bold' || !styleName) ? '#FFD400' : '#FFFFFF';
  const resolvedFont = resolvePreviewFont(fontId, sample);
  const boxStyle = { width: '100%', maxWidth: previewW, aspectRatio: spec.ar, margin: '0 auto', border: '1px solid #333', borderRadius: 16, background: 'linear-gradient(180deg,#2a2a2f,#101013)', position: 'relative', overflow: 'hidden' };
  const safeStyle = spec.h > spec.w ? { position: 'absolute', left: 0, right: 0, bottom: 0, height: '16%', background: 'linear-gradient(180deg,transparent,rgba(255,80,80,.10))' } : null;
  const textStyle = {
    position: 'absolute', left: '8%', right: '8%', bottom: marginBottom, textAlign: 'center',
    fontWeight: captionFontWeight(resolvedFont), lineHeight: 1.15, fontSize: fontPx, color,
    fontFamily: captionFontCss(resolvedFont),
    textShadow: `0 ${Math.max(1, Math.round(outline / 2))}px 0 rgba(0,0,0,.9), 0 0 ${Math.max(2, outline)}px rgba(0,0,0,.75)`,
    letterSpacing: 0.2, wordBreak: 'break-word',
  };
  const custom = String(sample || '').trim();
  const sampleNode = custom
    ? custom
    : (fmt === '16:9'
      ? (<>THIS IS <span style={{ color: highlight }}>YOUR</span> CAPTION</>)
      : (<>THIS IS<br /><span style={{ color: highlight }}>YOUR</span> CAPTION</>));
  return (
    <div style={boxStyle} aria-label='Caption preview'>
      <div style={{ position: 'absolute', inset: 0, opacity: 0.25, background: 'radial-gradient(circle at 50% 35%, #666, transparent 55%)' }} />
      <div style={textStyle}>{sampleNode}</div>
      {safeStyle && <div style={safeStyle} />}
    </div>
  );
}

export function CaptionFontSelect({ value, onChange, label = 'Font style', id }) {
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={normalizeCaptionFont(value)} onChange={(e) => onChange(e.target.value)}>
        {CAPTION_FONT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

export function CaptionFontPreviewBlock({ fontId, size = 'large', styleName = 'bold', format = '9:16', label = 'Live preview' }) {
  const [sample, setSample] = useState('');
  return (
    <div>
      <label style={{ marginTop: 0 }}>{label}</label>
      <CaptionPreview size={size} styleName={styleName} format={format} fontId={fontId} sample={sample} />
      <input
        value={sample}
        onChange={(e) => setSample(e.target.value)}
        placeholder='Type to test the font...'
        aria-label='Preview caption text'
        style={{ marginTop: 8, fontSize: 14, minHeight: 38 }}
      />
      <p className='tiny' style={{ marginTop: 6, marginBottom: 0 }}>Arabic and other non-Latin scripts automatically fall back to Noto Sans Arabic / Noto Sans.</p>
    </div>
  );
}


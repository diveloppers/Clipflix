'use client';

// Loaded lazily by RemotionOptions (and only on the options screens) so the
// Remotion Player bundle never ships on the rest of the app.
import {useMemo} from 'react';
import {Player} from '@remotion/player';
import {StylePreview} from '../../remotion/compositions/StylePreview';
import {FORMAT_SIZES} from '../../lib/remotionOptions.mjs';

function previewLanguage(language) {
  const code = String(language || 'en').toLowerCase();
  const rtl = ['ar', 'he', 'fa', 'ur'].some((c) => code.startsWith(c));
  return {code: code || 'en', dir: rtl ? 'rtl' : 'ltr', lang: code || 'en'};
}

function previewFont(font, rtl) {
  if (rtl) return 'noto_sans';
  const id = String(font || 'anton');
  return ['anton', 'montserrat', 'poppins', 'bebas_neue', 'bangers', 'noto_sans'].includes(id) ? id : 'anton';
}

export default function RemotionPreview({ format = '9:16', captionPreset = 'pop', captionSize = 'large', theme = 'viral', font = 'anton', language = 'auto', hookText = 'Your hook goes here', showHook = true, showCaptions = true, captionPositionY, captionAnchor = 'video', titleDuration = 'full', titlePosition = 'top', titleStyle = 'pill', presenter }) {
  const [width, height] = FORMAT_SIZES[format] || FORMAT_SIZES['9:16'];
  const lang = previewLanguage(language === 'auto' ? 'en' : language);
  const rtl = lang.dir === 'rtl';
  // Half-resolution live preview: the same layout at a quarter of the pixels.
  const previewW = Math.max(180, Math.round(width / 2));
  const previewH = Math.max(180, Math.round((previewW * height) / width));
  // Memoized props keep the Player from re-rendering when unrelated state changes.
  const inputProps = useMemo(() => ({
    theme,
    captionPreset,
    captionSize,
    font: previewFont(font, rtl),
    language: lang,
    hookText,
    showHook,
    progressBar: true,
    durationInFrames: 180,
    showCaptions,
    format,
    captionPositionY,
    captionAnchor,
    titleDuration,
    titlePosition,
    titleStyle,
    presenter,
  }), [theme, captionPreset, captionSize, font, rtl, lang, hookText, showHook, showCaptions, format, captionPositionY, captionAnchor, titleDuration, titlePosition, titleStyle, presenter]);
  return (
    <div style={{ maxWidth: 220, margin: '0 auto' }}>
      <div style={{ borderRadius: 14, overflow: 'hidden', border: '1px solid #2a2a36', background: '#050507', width: '100%', aspectRatio: `${width} / ${height}` }}>
        <Player
          component={StylePreview}
          inputProps={inputProps}
          durationInFrames={180}
          compositionWidth={previewW}
          compositionHeight={previewH}
          fps={30}
          style={{ width: '100%', height: '100%' }}
          controls={false}
          loop
          autoPlay
          initiallyMuted
        />
      </div>
      <div className='tiny' style={{ textAlign: 'center', marginTop: 6 }}>Live style preview · {format}</div>
    </div>
  );
}

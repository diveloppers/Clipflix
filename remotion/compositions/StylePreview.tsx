import React, {useMemo} from 'react';
import {AbsoluteFill, useVideoConfig} from 'remotion';
import {CaptionLayer} from '../components/CaptionLayer';
import {HookTitle, ProgressBar} from '../components/Overlays';
import {Presenter} from '../components/Presenter';
import {FontLoader} from '../fonts';
import {getTheme, type CaptionPreset, type CaptionSize, type ClipProps, type FontId, type Language, type PresenterConfig, type ThemeId} from '../props';

const SAMPLE_WORDS = ['This', 'is', 'how', 'ClipFlix', 'animates', 'captions', 'in', 'seconds'];

export type StylePreviewProps = {
  theme: ThemeId;
  captionPreset: CaptionPreset;
  captionSize: CaptionSize;
  font: FontId;
  language: Language;
  hookText: string;
  showHook: boolean;
  progressBar: boolean;
  durationInFrames: number;
  showCaptions?: boolean;
  format?: ClipProps['format'];
  captionPositionY?: number;
  captionAnchor?: ClipProps['captionAnchor'];
  titleDuration?: ClipProps['titleDuration'];
  titlePosition?: ClipProps['titlePosition'];
  titleStyle?: ClipProps['titleStyle'];
  presenter?: PresenterConfig;
};

// Browser-only sample used by the Remotion Player on the options screen. It
// costs nothing and does not need a saved plan or network media.
export const StylePreview: React.FC<StylePreviewProps> = (props) => {
  const pal = getTheme(props.theme);
  const {width, height} = useVideoConfig();
  const rtl = props.language.dir === 'rtl';
  const captions = useMemo(() => {
    const slot = 620;
    return SAMPLE_WORDS.map((word, i) => ({
      text: (i === 0 ? '' : ' ') + word,
      startMs: 150 + i * slot,
      endMs: 150 + (i + 1) * slot - 20,
      timestampMs: null,
      confidence: null,
      pageBreakAfter: i === 3 || i === SAMPLE_WORDS.length - 1,
    }));
  }, []);
  const scale = Math.max(width, height) / 1080;
  return (
    <FontLoader font={props.font} rtl={rtl}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 28% 18%, ${pal.secondary}66, transparent 52%), linear-gradient(155deg, ${pal.bg} 0%, #050507 100%)`,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute',
            width: 420 * scale,
            height: 420 * scale,
            right: -150 * scale,
            bottom: 260 * scale,
            borderRadius: '50%',
            background: `radial-gradient(circle, ${pal.highlight}55, transparent 68%)`,
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: '8%',
            top: '26%',
            width: '36%',
            height: '3%',
            borderRadius: 99,
            background: `linear-gradient(90deg, ${pal.accent}, ${pal.highlight})`,
            opacity: 0.85,
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: '8%',
            top: '32%',
            width: '24%',
            height: '2%',
            borderRadius: 99,
            background: `${pal.secondary}aa`,
          }}
        />
        <HookTitle
          text={props.showHook ? props.hookText : ''}
          theme={props.theme}
          font={props.font}
          language={props.language}
          titleDuration={props.titleDuration || 'full'}
          titlePosition={props.titlePosition || 'top'}
          titleStyle={props.titleStyle || 'pill'}
          format={props.format || '9:16'}
          captionPositionY={props.captionPositionY}
          captionAnchor={props.captionAnchor || 'video'}
          captionLines={2}
          captionFontSize={72}
          presenter={props.presenter}
        />
        <Presenter presenter={props.presenter} demo format={props.format || '9:16'} />
        {props.showCaptions !== false && (
          <CaptionLayer
            captions={captions as ClipProps['captions']}
            preset={props.captionPreset}
            captionSize={props.captionSize}
            theme={props.theme}
            font={props.font}
            language={props.language}
            emojis={{}}
            showEmojis={false}
            format={props.format || '9:16'}
            captionPositionY={props.captionPositionY}
            captionAnchor={props.captionAnchor || 'video'}
            cropMode='blur'
            titleEnabled={props.showHook && !!props.hookText}
            titleText={props.hookText}
            titlePosition={props.titlePosition || 'top'}
            titleStyle={props.titleStyle || 'pill'}
            presenter={props.presenter}
          />
        )}
        <ProgressBar theme={props.theme} visible={props.progressBar} />
      </AbsoluteFill>
    </FontLoader>
  );
};

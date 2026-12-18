import React from 'react';
import {AbsoluteFill} from 'remotion';
import {CaptionLayer} from '../components/CaptionLayer';
import {CreditLine, HookTitle, LowerThird, ProgressBar} from '../components/Overlays';
import {Presenter} from '../components/Presenter';
import {SmartVideo} from '../components/SmartVideo';
import {FontLoader} from '../fonts';
import {getTheme, type ClipProps} from '../props';
import {defaultCaptionY} from '../layout';
import {volumeAtTime} from '../../lib/presenter.mjs';

export const ClipAnimated: React.FC<ClipProps> = (props) => {
  const pal = getTheme(props.theme);
  const rtl = props.language.dir === 'rtl';
  const captionPositionY = typeof props.captionPositionY === 'number' ? props.captionPositionY : defaultCaptionY(props.format);
  const captionAnchor = props.captionAnchor || 'video';
  const cropMode = props.crop?.mode === 'face' ? 'face' : 'blur';
  const titlePosition = props.titlePosition || 'top';
  const titleStyle = props.titleStyle || 'pill';
  const titleDuration = props.titleDuration || 'full';
  const presenter = props.presenter;
  const duck = presenter?.enabled ? presenter.duck : null;
  const hasPresenterVoice = !!(presenter?.enabled && presenter.mode === 'explainer' && presenter.voice?.audioUrl);
  const volume = duck && Array.isArray(duck.windows) && duck.windows.length
    ? (frame: number) => volumeAtTime(duck.windows, frame / 30, {duckVolume: duck.volume, muteDuringSpeech: duck.muteDuringSpeech})
    : hasPresenterVoice && duck
      ? (duck.muteDuringSpeech ? 0 : duck.volume)
      : 1;
  return (
    <FontLoader font={props.font} rtl={rtl}>
      <AbsoluteFill style={{background: pal.bg}}>
        <SmartVideo
          src={props.sourceUrl}
          trimBefore={Math.round(props.clipStart * 30)}
          durationInFrames={props.durationInFrames}
          crop={props.crop}
          volume={volume}
        />
        <AbsoluteFill
          style={{
            background: 'linear-gradient(to top, rgba(0,0,0,.62) 0%, rgba(0,0,0,0) 42%)',
            pointerEvents: 'none',
          }}
        />
        <HookTitle
          text={props.hookText}
          theme={props.theme}
          font={props.font}
          language={props.language}
          titleDuration={titleDuration}
          titlePosition={titlePosition}
          titleStyle={titleStyle}
          format={props.format}
          captionPositionY={captionPositionY}
          captionAnchor={captionAnchor}
          cropMode={cropMode}
          presenter={presenter}
        />
        <Presenter presenter={presenter} format={props.format} captions={props.captions} />
        <CaptionLayer
          captions={props.captions}
          preset={props.captionPreset}
          captionSize={props.captionSize}
          theme={props.theme}
          font={props.font}
          language={props.language}
          emojis={props.emojis}
          showEmojis={props.showEmojis}
          format={props.format}
          captionPositionY={captionPositionY}
          captionAnchor={captionAnchor}
          cropMode={cropMode}
          titleEnabled={props.showHook && !!props.hookText}
          titleText={props.hookText}
          titlePosition={titlePosition}
          titleStyle={titleStyle}
          presenter={presenter}
        />
        <LowerThird name={props.lowerThird} theme={props.theme} font={props.font} />
        <CreditLine text={props.creditLine} theme={props.theme} />
        <ProgressBar theme={props.theme} visible={props.progressBar} />
      </AbsoluteFill>
    </FontLoader>
  );
};

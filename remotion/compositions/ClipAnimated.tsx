import React from 'react';
import {AbsoluteFill} from 'remotion';
import {CaptionLayer} from '../components/CaptionLayer';
import {CreditLine, HookTitle, LowerThird, ProgressBar} from '../components/Overlays';
import {SmartVideo} from '../components/SmartVideo';
import {FontLoader} from '../fonts';
import {getTheme, type ClipProps} from '../props';
import {defaultCaptionY} from '../layout';

export const ClipAnimated: React.FC<ClipProps> = (props) => {
  const pal = getTheme(props.theme);
  const rtl = props.language.dir === 'rtl';
  const captionPositionY = typeof props.captionPositionY === 'number' ? props.captionPositionY : defaultCaptionY(props.format);
  const captionAnchor = props.captionAnchor || 'video';
  const cropMode = props.crop?.mode === 'face' ? 'face' : 'blur';
  const titlePosition = props.titlePosition || 'top';
  const titleStyle = props.titleStyle || 'pill';
  const titleDuration = props.titleDuration || 'full';
  return (
    <FontLoader font={props.font} rtl={rtl}>
      <AbsoluteFill style={{background: pal.bg}}>
        <SmartVideo
          src={props.sourceUrl}
          trimBefore={Math.round(props.clipStart * 30)}
          durationInFrames={props.durationInFrames}
          crop={props.crop}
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
        />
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
        />
        <LowerThird name={props.lowerThird} theme={props.theme} font={props.font} />
        <CreditLine text={props.creditLine} theme={props.theme} />
        <ProgressBar theme={props.theme} visible={props.progressBar} />
      </AbsoluteFill>
    </FontLoader>
  );
};

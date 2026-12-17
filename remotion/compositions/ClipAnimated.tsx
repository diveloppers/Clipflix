import React from 'react';
import {AbsoluteFill} from 'remotion';
import {CaptionLayer} from '../components/CaptionLayer';
import {CreditLine, HookTitle, LowerThird, ProgressBar} from '../components/Overlays';
import {SmartVideo} from '../components/SmartVideo';
import {FontLoader} from '../fonts';
import {getTheme, type ClipProps} from '../props';

export const ClipAnimated: React.FC<ClipProps> = (props) => {
  const pal = getTheme(props.theme);
  const rtl = props.language.dir === 'rtl';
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
        <HookTitle text={props.hookText} theme={props.theme} font={props.font} language={props.language} />
        <CaptionLayer
          captions={props.captions}
          preset={props.captionPreset}
          captionSize={props.captionSize}
          theme={props.theme}
          font={props.font}
          language={props.language}
          emojis={props.emojis}
          showEmojis={props.showEmojis}
        />
        <LowerThird name={props.lowerThird} theme={props.theme} font={props.font} />
        <CreditLine text={props.creditLine} theme={props.theme} />
        <ProgressBar theme={props.theme} visible={props.progressBar} />
      </AbsoluteFill>
    </FontLoader>
  );
};

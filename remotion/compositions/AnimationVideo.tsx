import React, {useMemo} from 'react';
import {AbsoluteFill, Sequence, useVideoConfig} from 'remotion';
import {AnimationScene, type AnimationSceneData, type WordTiming} from '../animation/Scene';
import {CaptionLayer} from '../components/CaptionLayer';
import {FontLoader} from '../fonts';
import {planCaptions, sceneDurations, sceneStarts, ANIMATION_FPS} from '../../lib/animationPlan.mjs';
import type {CaptionToken, Format} from '../props';

export type AnimationVideoProps = {
  plan: {
    title: string;
    style: string;
    format: string;
    targetSeconds: number;
    language: string;
    scenes: AnimationSceneData[];
    style_guide?: {palette?: string; mood?: string; line?: string; typography?: string};
  };
  narrationByScene?: Record<string, string>;
  wordTimingsByScene?: Record<string, WordTiming[]>;
  audioDurations?: Record<string, number>;
  sfxByScene?: Record<string, Record<string, string>>;
  theme?: string;
  accents?: string[];
  captionStyle?: string;
  captionSize?: string;
  captionPosition?: string;
  showCaptions?: boolean;
  font?: string;
  crossfadeSeconds?: number;
};

const CAPTION_Y: Record<string, number> = {top: 16, upper: 32, middle: 50, lower: 74, bottom: 82};
const CAPTION_THEME: Record<string, 'viral' | 'neon' | 'sunset' | 'ocean' | 'mono'> = {light: 'sunset', dark: 'viral', paper: 'mono'};

function languageFor(code: string) {
  const c = String(code || 'en').toLowerCase();
  const rtl = ['ar', 'he', 'fa', 'ur'].some((x) => c.startsWith(x));
  return {code: c, dir: (rtl ? 'rtl' : 'ltr') as 'rtl' | 'ltr', lang: c};
}

// One composition used by the sandbox render, the dev gallery and the
// @remotion/player preview. Scenes are sequenced from the REAL narration
// durations when they exist (audioDurations), otherwise from a word estimate.
export const AnimationVideo: React.FC<AnimationVideoProps> = ({
  plan,
  narrationByScene = {},
  wordTimingsByScene = {},
  audioDurations = {},
  sfxByScene = {},
  theme = 'light',
  accents = [],
  captionStyle = 'pop',
  captionSize = 'large',
  captionPosition = 'lower',
  showCaptions = true,
  font = 'poppins',
  crossfadeSeconds = 0,
}) => {
  const {fps} = useVideoConfig();
  const scenes = Array.isArray(plan?.scenes) ? plan.scenes : [];
  const durations = useMemo(() => sceneDurations(plan, audioDurations), [plan, audioDurations]);
  const startsSec = useMemo(() => sceneStarts(durations, crossfadeSeconds), [durations, crossfadeSeconds]);
  const durationsFrames = durations.map((d) => Math.max(1, Math.round(d * fps)));
  const captions: CaptionToken[] = useMemo(
    () => planCaptions(plan, {wordTimingsByScene, offsetByScene: startsSec}) as CaptionToken[],
    [plan, wordTimingsByScene, startsSec],
  );
  const language = languageFor(plan?.language);
  const format = (plan?.format || '9:16') as Format;
  const captionTheme = CAPTION_THEME[theme] || 'viral';
  const resolvedAccents = (Array.isArray(accents) && accents.length ? accents : ['#ff6b6b', '#ffb703', '#48cae4']).slice(0, 3);

  return (
    <FontLoader font={font as 'poppins'} rtl={language.dir === 'rtl'}>
      <AbsoluteFill style={{background: theme === 'dark' ? '#14131a' : '#f6f4ef'}}>
        {scenes.map((scene, i) => {
          const id = scene.id || `s${i + 1}`;
          return (
            <Sequence key={id} from={Math.round(startsSec[i] * fps)} durationInFrames={durationsFrames[i]} layout="none">
              <AnimationScene
                scene={scene}
                index={i}
                durationInFrames={durationsFrames[i]}
                style={plan.style}
                format={format}
                themeId={theme}
                accents={resolvedAccents}
                wordTimings={wordTimingsByScene[id] || []}
                narrationUrl={narrationByScene[id] || ''}
                sfxUrls={sfxByScene[id] || {}}
                nextSceneTransition={scenes[i + 1]?.transition}
              />
            </Sequence>
          );
        })}
        {showCaptions && captions.length > 0 ? (
          <CaptionLayer
            captions={captions}
            preset={(captionStyle as 'pop') || 'pop'}
            captionSize={(captionSize as 'large') || 'large'}
            theme={captionTheme}
            font={(font as 'poppins') || 'poppins'}
            language={language}
            emojis={{}}
            showEmojis={false}
            format={format}
            captionPositionY={CAPTION_Y[captionPosition] ?? CAPTION_Y.lower}
            captionAnchor="canvas"
            paging="words"
          />
        ) : null}
      </AbsoluteFill>
    </FontLoader>
  );
};

export const animationFps = ANIMATION_FPS;

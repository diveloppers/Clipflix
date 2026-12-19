import React, {useMemo} from 'react';
import {Audio, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {Rig, type MouthShape} from './Rig';
import {Background, type BackgroundTheme} from './Backgrounds';
import {Prop} from './Props';
import {Callouts, Camera, Chart, KineticText, cameraProgress, transitionStyle} from './Effects';
import {HandDrawn} from './HandDrawn';
import {OverviewShot} from './Overview';
import {Stickers} from './Stickers';
import {Bubbles} from './Bubbles';
import {Evidence} from './Evidence';
import {ChapterCard, LowerThird} from './Chapters';
import {Crowd} from './Crowd';
import {wordIndexAt, resolveActionTime, activeAction} from '../../lib/animationPlan.mjs';
import {mouthForChar} from '../../lib/rig.mjs';
import {ANIMATION_THEMES, pickId, POSE_IDS, EMOTION_IDS} from './vocab.mjs';

export type WordTiming = {word: string; start: number; end: number};

export type AnimationSceneData = {
  id: string;
  narration: string;
  background: string;
  characters: Array<{character: string; pose: string; emotion: string; actions: Array<{pose: string; emotion: string; at: {type: string; seconds: number; wordIndex: number}; duration: number; prop: string; moveTo: {x: number; y: number} | null}>}>;
  props: string[];
  camera: string;
  text: Array<{text: string; style: string; atWord: number}>;
  chart: {type: string; title: string; values: Array<{label: string; value: number}>} | null;
  callouts: Array<{type: string; x: number; y: number; label: string}>;
  handDrawn?: Array<{type: string; text: string; x: number; y: number}>;
  overview?: {type: string; region: string; title: string; events: Array<{label: string; at: number}>} | null;
  stickers?: Array<{id: string; x: number; y: number; attachTo: string; at: number; duration: number}>;
  bubbles?: Array<{type: string; character: string; text: string; style: string}>;
  evidence?: Array<{type: string; title: string; lines: string[]}>;
  chapter?: {number: number; title: string; subtitle: string; design: string; progress: boolean} | null;
  lowerThird?: {name: string; place: string} | null;
  crowd?: {count: number; mood: string; style: string} | null;
  beats?: Array<{at: number; kind: string; value: string}>;
  holdSeconds?: number;
  transition: string;
  sfx: string[];
  mood: string;
};

export type AnimationSceneProps = {
  scene: AnimationSceneData;
  index: number;
  durationInFrames: number;
  style: string;
  format: string;
  themeId: string;
  accents: string[];
  wordTimings: WordTiming[];
  narrationUrl?: string;
  sfxUrls?: Record<string, string>;
  nextSceneTransition?: string;
};

// Characters live in the upper-middle so captions at the bottom never cover
// their faces or feet.
const SAFE_H = 0.62;

function mouthAt(t: number, wordTimings: WordTiming[], narration: string): MouthShape {
  if (wordTimings.length) {
    const idx = wordIndexAt(wordTimings, t);
    const w = wordTimings[idx];
    const text = String(w?.word || '');
    const chars = text.replace(/\s/g, '');
    if (chars) {
      const span = Math.max(0.05, Number(w.end) - Number(w.start));
      const p = Math.max(0, Math.min(0.999, (t - Number(w.start)) / span));
      return mouthForChar(chars[Math.floor(p * chars.length)]) as MouthShape;
    }
  }
  const words = narration.trim().split(/\s+/);
  if (!words.length) return 'closed';
  const estimated = Math.min(words.length - 1, Math.floor(t * 2.5));
  const w = words[estimated] || '';
  return (w ? mouthForChar(w[w.length - 1]) : 'closed') as MouthShape;
}

export const AnimationScene: React.FC<AnimationSceneProps> = ({scene, index, durationInFrames, style, format, themeId, accents, wordTimings, narrationUrl, sfxUrls = {}}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const t = frame / fps;
  const durationSec = durationInFrames / fps;
  const themeDef = ANIMATION_THEMES.find((x) => x.id === themeId) || ANIMATION_THEMES[0];
  const dark = themeDef.id === 'dark';
  const theme: BackgroundTheme = {
    bg: themeDef.bg,
    ink: themeDef.ink,
    muted: themeDef.mute,
    accent: accents[0] || themeDef.accents[0],
    dark,
  };
  const transitionFrames = Math.round(fps * 0.45);
  const enter = transitionStyle(scene.transition, frame / Math.max(1, transitionFrames));
  const progress = cameraProgress(frame, durationInFrames);
  const activeWord = wordIndexAt(wordTimings, t);
  const activeWordGlobal = activeWord;

  const characters = useMemo(() => {
    const list = Array.isArray(scene.characters) ? scene.characters.slice(0, 3) : [];
    return list.map((c, i) => {
      const action = activeAction(c.actions, t, {wordTimings, sceneDuration: durationSec});
      const defaultX = list.length === 1 ? 0.5 : 0.3 + (0.4 * i) / Math.max(1, list.length - 1);
      let x = defaultX;
      let y = 0.92;
      if (action?.moveTo) {
        const since = Math.max(0, t - action.startedAt);
        const k = Math.min(1, since / Math.max(0.15, action.duration || 0.8));
        x = defaultX + ((action.moveTo.x ?? defaultX) - defaultX) * k;
        y = 0.92 + ((action.moveTo.y ?? 0.92) - 0.92) * k;
      }
      const pop = spring({frame: frame - Math.round(resolveActionTime(action || {at: {type: 'scene', seconds: 0}}, {wordTimings, sceneDuration: durationSec}) * fps), fps, config: {damping: 14, stiffness: 140}});
      return {
        ...c,
        pose: action?.pose || c.pose,
        emotion: action?.emotion || c.emotion,
        prop: action?.prop && action.prop !== 'none' ? action.prop : '',
        x, y,
        scale: 0.96 + Math.max(0, Math.min(1, pop)) * 0.04,
        mouth: mouthAt(t, wordTimings, scene.narration),
      };
    });
  }, [scene, t, frame, fps, durationSec, wordTimings]);

  const sfxWindows = useMemo(() => {
    const list = Array.isArray(scene.sfx) ? scene.sfx : [];
    return list.map((id, i) => ({id, from: Math.round((0.15 + i * 0.7) * fps), url: sfxUrls[id]})).filter((x) => x.url);
  }, [scene.sfx, fps, sfxUrls]);

  // Pacing beats become real visual changes: a camera move, an extra sticker
  // or an extra prop. The latest beat of each kind wins; all are seek safe.
  const beats = Array.isArray(scene.beats) ? scene.beats : [];
  const pastBeats = beats.filter((b) => Number(b.at) <= t);
  const cameraMove = [...pastBeats].reverse().find((b) => b.kind === 'camera')?.value || scene.camera;
  const beatStickers = pastBeats.filter((b) => b.kind === 'sticker' && Number(b.at) > 0).map((b, i) => ({
    id: b.value, x: 0.82, y: 0.24 + i * 0.08, attachTo: '', at: Number(b.at), duration: Math.max(1, durationSec - Number(b.at)),
  }));
  const beatProps = pastBeats.filter((b) => b.kind === 'prop').map((b) => b.value);

  const charH = height * (format === '16:9' ? 0.66 : 0.46);
  const groundY = height * (format === '16:9' ? 0.78 : SAFE_H);

  return (
    <div style={{position: 'absolute', inset: 0, overflow: 'hidden', ...enter}}>
      {narrationUrl ? (
        <Audio
          src={narrationUrl}
          volume={sfxWindows.length
            ? (f: number) => (sfxWindows.some((w) => f >= w.from - 2 && f <= w.from + Math.round(fps * 0.35)) ? 0.8 : 1)
            : 1}
        />
      ) : null}
      {sfxWindows.map((w, i) => (
        <Sequence key={i} from={w.from} durationInFrames={Math.max(4, Math.round(fps * 0.35))}>
          <Audio src={w.url} volume={0.32} />
        </Sequence>
      ))}
      <Camera move={cameraMove} progress={progress} frame={frame} focusX={characters[0]?.x || 0.5}>
        <div style={{position: 'absolute', inset: 0}}>
          <Background id={scene.background} p={progress} theme={theme} />
          <Crowd crowd={scene.crowd} frame={frame} fps={fps} seed={scene.id || `s${index}`} theme={{ink: theme.ink, accent: theme.accent, muted: theme.muted}} />
          <HandDrawn items={scene.handDrawn} frame={frame} fps={fps} theme={{ink: theme.ink, accent: theme.accent}} showHand={scene.background === 'whiteboard'} />
          <OverviewShot overview={scene.overview} frame={frame} fps={fps} durationInFrames={durationInFrames} theme={{ink: theme.ink, accent: theme.accent, muted: theme.muted}} />
          <Callouts callouts={scene.callouts} theme={{ink: theme.ink, accent: theme.accent}} appear={Math.min(1, frame / Math.max(1, fps * 0.6))} />
          {characters.map((c, i) => (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: `${c.x * 100}%`,
                top: groundY - charH * 0.9,
                width: charH,
                height: charH,
                marginLeft: -charH / 2,
                transform: `scale(${c.scale})`,
                transformOrigin: '50% 90%',
              }}
            >
              <svg viewBox="0 0 200 200" width="100%" height="100%" aria-hidden="true">
                <Rig
                  character={c.character}
                  pose={pickId(c.pose, POSE_IDS, 'idle')}
                  emotion={pickId(c.emotion, EMOTION_IDS, 'neutral')}
                  mouth={c.mouth}
                  frame={frame + i * 13}
                  fps={fps}
                  phase={(t / Math.max(0.4, durationSec)) * 2 + i * 0.33}
                  prop={c.prop}
                  scale={1}
                  lineColor={dark ? '#f4f2ff' : ''}
                />
              </svg>
            </div>
          ))}
          {[...scene.props, ...beatProps].slice(0, 6).map((id, i) => (
            <div key={id + i} style={{position: 'absolute', left: `${8 + i * 11}%`, top: groundY - height * 0.1, width: height * 0.09, height: height * 0.09, opacity: 0.95}}>
              <Prop id={id} color={accents[i % Math.max(1, accents.length)] || themeDef.accents[0]} ink={theme.ink} scale={0.9} />
            </div>
          ))}
          <Stickers
            stickers={[...(scene.stickers || []), ...beatStickers].slice(0, 4)}
            frame={frame}
            fps={fps}
            sceneDuration={durationSec}
            anchors={Object.fromEntries(characters.map((c) => [c.character, {x: c.x, y: Math.max(0.08, c.y - 0.24)}]))}
            theme={{ink: theme.ink, accent: theme.accent}}
          />
          <Bubbles
            bubbles={scene.bubbles}
            frame={frame}
            fps={fps}
            anchors={Object.fromEntries(characters.map((c) => [c.character, {x: c.x, y: Math.max(0.08, c.y - 0.24)}]))}
            theme={{ink: theme.ink, accent: theme.accent, bg: themeDef.bg}}
            format={format}
          />
          <Evidence evidence={scene.evidence} frame={frame} fps={fps} theme={{ink: theme.ink, accent: theme.accent, bg: themeDef.bg}} format={format} />
          <ChapterCard chapter={scene.chapter} frame={frame} fps={fps} durationInFrames={durationInFrames} theme={{ink: theme.ink, accent: theme.accent, bg: themeDef.bg}} format={format} />
          <LowerThird lowerThird={scene.lowerThird} frame={frame} fps={fps} theme={{ink: theme.ink, accent: theme.accent, bg: themeDef.bg}} format={format} />
          <KineticText items={scene.text} activeWord={activeWordGlobal} frame={frame} theme={{ink: theme.ink, accent: theme.accent}} />
          <Chart chart={scene.chart} progress={interpolate(frame, [0, Math.max(1, durationInFrames * 0.5)], [0, 1], {extrapolateRight: 'clamp'})} theme={{ink: theme.ink, accent: theme.accent, bg: themeDef.bg}} />
        </div>
      </Camera>
      {/* keep an index reference for deterministic seeds */}
      <div style={{display: 'none'}}>{index}</div>
    </div>
  );
};

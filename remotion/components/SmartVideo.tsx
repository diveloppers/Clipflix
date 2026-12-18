import React, {useMemo} from 'react';
import {OffthreadVideo, useCurrentFrame, useVideoConfig, type VolumeProp} from 'remotion';
import type {CropPlan, FaceSample} from '../props';

function sampleAt(samples: FaceSample[], t: number): FaceSample | null {
  if (!samples.length) return null;
  if (t <= samples[0].t) return samples[0];
  const last = samples[samples.length - 1];
  if (t >= last.t) return last;
  for (let i = 1; i < samples.length; i++) {
    const b = samples[i];
    if (b.t >= t) {
      const a = samples[i - 1];
      const span = b.t - a.t || 1;
      const k = (t - a.t) / span;
      return {
        t,
        cx: a.cx + (b.cx - a.cx) * k,
        cy: a.cy + (b.cy - a.cy) * k,
        w: a.w + (b.w - a.w) * k,
        h: a.h + (b.h - a.h) * k,
      };
    }
  }
  return last;
}

// Uses the pipeline's face-tracking samples when they exist. Otherwise the
// source is fitted with a blurred background, matching the FFmpeg look.
export const SmartVideo: React.FC<{
  src: string;
  trimBefore: number;
  durationInFrames: number;
  crop: CropPlan;
  volume?: VolumeProp;
}> = ({src, trimBefore, durationInFrames, crop, volume = 1}) => {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const samples = useMemo(() => [...(crop.samples || [])].sort((a, b) => a.t - b.t), [crop.samples]);
  const useFace = crop.mode === 'face' && samples.length > 0;
  const point = useFace ? sampleAt(samples, frame / 30) : null;

  const geo = useMemo(() => {
    if (!point) return null;
    const srcW = point.w || 1920;
    const srcH = point.h || 1080;
    const targetAr = width / height;
    let cropW = srcH * targetAr;
    let cropH = srcH;
    if (cropW > srcW) {
      cropW = srcW;
      cropH = cropW / targetAr;
    }
    const scale = width / cropW;
    const maxX = srcW - cropW;
    const maxY = srcH - cropH;
    const x = Math.min(maxX, Math.max(0, point.cx - cropW / 2));
    const y = Math.min(maxY, Math.max(0, point.cy - cropH / 2));
    return {srcW, srcH, scale, x, y};
  }, [point, width, height]);

  const common = {src, trimBefore, durationInFrames, volume};

  if (geo) {
    return (
      <div style={{position: 'absolute', inset: 0, overflow: 'hidden', background: '#000'}}>
        <div
          style={{
            position: 'absolute',
            width: geo.srcW * geo.scale,
            height: geo.srcH * geo.scale,
            left: -geo.x * geo.scale,
            top: -geo.y * geo.scale,
          }}
        >
          <OffthreadVideo {...common} style={{width: '100%', height: '100%', objectFit: 'fill'}} />
        </div>
      </div>
    );
  }

  return (
    <div style={{position: 'absolute', inset: 0, overflow: 'hidden', background: '#000'}}>
      <OffthreadVideo
        {...common}
        style={{
          position: 'absolute', inset: 0,
          width: '100%', height: '100%', objectFit: 'cover',
          filter: 'blur(38px) brightness(0.55)', transform: 'scale(1.25)',
        }}
      />
      <OffthreadVideo
        {...common}
        style={{position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain'}}
      />
    </div>
  );
};

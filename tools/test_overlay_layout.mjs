import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTION_Y_PRESETS,
  DEFAULT_CAPTION_Y,
  computeCaptionRect,
  computeOverlayLayout,
  computeTitleRect,
  computeVisibleVideoRect,
  resolveCollision,
  titleDurationSeconds,
} from '../lib/overlayLayout.mjs';

const FORMATS = ['9:16', '1:1', '4:5', '16:9'];
const SIZES = {'9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080]};

function overlaps(a, b) {
  if (!a || !b) return false;
  return !(a.bottom <= b.y || b.bottom <= a.y || a.right <= b.x || b.right <= a.x);
}

test('title duration modes: whole video stays to the end', () => {
  assert.equal(titleDurationSeconds('full', 47.5), 47.5);
  assert.equal(titleDurationSeconds('3s', 47.5), 3);
  assert.equal(titleDurationSeconds('10s', 47.5), 10);
  // Unknown / missing clip duration must not cut the hook at 3 seconds.
  assert.ok(titleDurationSeconds('full', 0) > 1000);
});

test('caption presets and per-format defaults', () => {
  assert.deepEqual(CAPTION_Y_PRESETS.map((p) => p.value), [12, 30, 50, 66, 82]);
  assert.deepEqual(DEFAULT_CAPTION_Y, {'9:16': 58, '1:1': 70, '4:5': 68, '16:9': 72});
});

test('anchor to video moves captions inside the visible (contain) video rectangle', () => {
  const canvasW = 1080;
  const canvasH = 1920;
  // 16:9 source letterboxed into 9:16 canvas (blur/letterbox layout)
  const videoRect = computeVisibleVideoRect(canvasW, canvasH, 1920, 1080, 'contain');
  assert.ok(videoRect.y > 0, 'visible video should be inset vertically');
  const args = {
    canvasW, canvasH, format: '9:16', positionYPercent: 58, captionBlockH: 150, captionBlockW: 900,
  };
  const onVideo = computeCaptionRect({...args, anchor: 'video', videoRect});
  const onCanvas = computeCaptionRect({...args, anchor: 'canvas'});
  assert.ok(onVideo.y < onCanvas.y, 'video-anchored captions must sit higher than canvas-anchored ones');
  assert.ok(onVideo.y >= videoRect.y && onVideo.bottom <= videoRect.bottom + 1);
  // Never in the bottom 18% safe area of 9:16.
  assert.ok(onVideo.bottom <= canvasH * 0.82 + 1);
});

test('anchor to canvas fills the whole frame for cover layouts', () => {
  for (const fmt of FORMATS) {
    const [w, h] = SIZES[fmt];
    const videoRect = computeVisibleVideoRect(w, h, w, h, 'cover');
    assert.equal(videoRect.y, 0);
    assert.equal(videoRect.h, h);
  }
});

test('collision engine separates title and captions for all four formats', () => {
  for (const fmt of FORMATS) {
    const [canvasW, canvasH] = SIZES[fmt];
    const titleRect = computeTitleRect({
      canvasW, canvasH, format: fmt, position: 'top', style: 'pill', text: 'A short hook',
    });
    // Deliberately collide: both at the top preset.
    const captionRect = computeCaptionRect({
      canvasW, canvasH, format: fmt, positionYPercent: 12, anchor: 'canvas', captionBlockH: 160, captionBlockW: canvasW * 0.9,
    });
    assert.ok(overlaps(titleRect, captionRect), `${fmt}: test setup should overlap`);
    const resolved = resolveCollision({canvasW, canvasH, format: fmt, titleRect, captionRect});
    assert.equal(resolved.moved, true, `${fmt}: collision should be resolved`);
    assert.ok(!overlaps(resolved.titleRect, resolved.captionRect), `${fmt}: still overlapping`);
    assert.ok(resolved.captionRect.y >= 0, `${fmt}: caption above canvas`);
    assert.ok(resolved.captionRect.bottom <= canvasH, `${fmt}: caption below canvas`);
  }
});

test('full overlay layout respects safe areas on 9:16 with presenter slot reserved', () => {
  const layout = computeOverlayLayout({
    format: '9:16', canvasW: 1080, canvasH: 1920, sourceW: 1920, sourceH: 1080,
    layoutMode: 'contain', captionPositionY: 82, anchor: 'video', captionBlockH: 170,
    titleText: 'This hook stays until the end', titlePosition: 'top', titleEnabled: true,
  });
  assert.ok(layout.captionRect.y >= layout.safeAreas.top);
  assert.ok(layout.captionRect.bottom <= 1920 - layout.safeAreas.bottom + 1);
  assert.ok(layout.titleRect.bottom < layout.captionRect.y || layout.captionRect.bottom < layout.titleRect.y);
});

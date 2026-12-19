// Pure render policy helpers shared by the detached render script and tests.
// Keeping them here means the retry and size-aware encode rules can be tested
// without launching a sandbox.

export const OUTPUT_LIMIT = 48 * 1024 * 1024;

export function initialVideoKbps({targetBytes = 46 * 1024 * 1024, durationSec = 10, audioKbps = 128} = {}) {
  const sec = Math.max(0.5, Number(durationSec) || 0.5);
  const target = Math.max(1, Number(targetBytes) || 1);
  return Math.max(160, Math.min(8000, Math.floor(((target * 8) / sec) / 1000) - audioKbps));
}

export function nextKbpsForSize({initialKbps, sizeBytes, limitBytes = OUTPUT_LIMIT} = {}) {
  const size = Math.max(1, Number(sizeBytes) || 1);
  const limit = Math.max(1, Number(limitBytes) || OUTPUT_LIMIT);
  return Math.max(120, Math.floor(Number(initialKbps || 0) * ((limit * 0.92) / size) * 0.85));
}

// Animation has NO FFmpeg fallback: it retries once at 720p with one worker,
// then fails while keeping the storyboard and the preview.
export function retryPlan(kind) {
  if (kind !== 'animation') return null;
  return {scale: 2 / 3, concurrency: 1, label: 'retry 720p', kbpsFactor: 0.55};
}

export function animationStoragePath({dir, format = '9:16', now = Date.now(), rand = 'abcdef'}) {
  const fmtKey = String(format).replace(/:/g, 'x');
  return `${String(dir).replace(/\/$/, '')}/${now}_${rand}_${fmtKey}.mp4`;
}

export function estimate3dAllowed(estimate60Seconds, limitSeconds = 15 * 60) {
  const v = Number(estimate60Seconds);
  return Number.isFinite(v) && v > 0 && v <= limitSeconds;
}

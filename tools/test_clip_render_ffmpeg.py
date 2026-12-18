#!/usr/bin/env python3
"""Real FFmpeg engine render test for one clip with title + captions.

Run from the repo root: python3 tools/test_clip_render_ffmpeg.py

Generates a synthetic source, calls pipeline.render_clip() directly (no
Supabase/network), verifies the output geometry, duration and frame count, and
compares pixels against an overlay-free render to prove the title and captions
actually drew. Artifacts land in .artifacts/clip-render/ (gitignored).
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPELINE_DIR = ROOT / 'pipeline'
ART = ROOT / '.artifacts' / 'clip-render'
FFMPEG = shutil.which('ffmpeg') or 'ffmpeg'
FFPROBE = shutil.which('ffprobe') or 'ffprobe'


def run(cmd):
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if p.returncode != 0:
        raise RuntimeError('command failed: ' + ' '.join(cmd[:6]) + '\n' + (p.stderr or p.stdout)[-800:])
    return p.stdout


def probe(path):
    return json.loads(run([
        FFPROBE, '-v', 'error', '-count_frames',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,nb_read_frames,r_frame_rate',
        '-show_entries', 'format=duration', '-of', 'json', str(path),
    ]))


def gray_frame(path, t):
    p = subprocess.run(
        [FFMPEG, '-y', '-ss', str(t), '-i', str(path), '-frames:v', '1',
         '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if p.returncode != 0 or not p.stdout:
        raise RuntimeError('could not extract frame at ' + str(t))
    return p.stdout


def frame_diff(a, b):
    n = min(len(a), len(b))
    if n <= 0:
        return 0
    return sum(1 for i in range(n) if abs(a[i] - b[i]) > 18)


def main():
    ART.mkdir(parents=True, exist_ok=True)
    src = ART / 'source.mp4'
    run([
        FFMPEG, '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=6',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-shortest', str(src),
    ])

    os.chdir(PIPELINE_DIR)
    sys.path.insert(0, str(PIPELINE_DIR))
    import pipeline  # noqa: E402

    words = [
        {'w': 'MAKE', 's': 1.0, 'e': 1.6},
        {'w': 'EVERY', 's': 1.6, 'e': 2.2},
        {'w': 'WORD', 's': 2.2, 'e': 2.8},
        {'w': 'LAND', 's': 2.8, 'e': 3.4},
    ]
    options = {
        'quality': '480', 'hookOverlay': True, 'captions': True,
        'captionFont': 'anton', 'captionSize': 'large', 'captionStyle': 'bold',
        'smartReframe': False, 'captionPositionY': 58, 'captionAnchor': 'video',
    }

    overlay_out = ART / 'ffmpeg_with_overlays.mp4'
    state = {}
    pipeline.render_clip(str(src), 1.0, 4.0, words, 'TEST HOOK', options,
                         str(overlay_out), 0, True, fmt='9:16', caption_state=state)
    if not overlay_out.exists() or overlay_out.stat().st_size < 5000:
        raise AssertionError('FFmpeg render produced no usable output')
    if state.get('warnings'):
        raise AssertionError('FFmpeg render reported warnings: ' + str(state['warnings']))

    meta = probe(overlay_out)
    stream = (meta.get('streams') or [{}])[0]
    width, height = int(stream.get('width') or 0), int(stream.get('height') or 0)
    frames = int(stream.get('nb_read_frames') or 0)
    duration = float((meta.get('format') or {}).get('duration') or 0)
    assert (width, height) == (480, 852), 'unexpected 9:16 geometry: %sx%s' % (width, height)
    assert 2.5 <= duration <= 3.5, 'unexpected duration: %s' % duration
    assert frames >= 60, 'too few frames: %s' % frames
    print('PASS ffmpeg render | %sx%s | %.2fs | %d frames | %d bytes' % (
        width, height, duration, frames, overlay_out.stat().st_size))

    plain_out = ART / 'ffmpeg_plain.mp4'
    plain_options = dict(options, hookOverlay=False, captions=False)
    pipeline.render_clip(str(src), 1.0, 4.0, [], '', plain_options,
                         str(plain_out), 1, False, fmt='9:16')

    # Both renders use the same source range, so a same-timestamp pixel
    # difference can only come from the title/caption overlays.
    for t, label in [(0.3, 'title'), (1.2, 'caption')]:
        changed = frame_diff(gray_frame(overlay_out, t), gray_frame(plain_out, t))
        assert changed > 300, '%s overlay did not render (changed pixels: %d)' % (label, changed)
        print('PASS ffmpeg %s overlay | %d changed pixels' % (label, changed))

    # render_clip writes temporary ASS files into the pipeline working dir.
    for name in ('clip_0_9x16.ass', 'clip_1_9x16.ass'):
        try:
            (PIPELINE_DIR / name).unlink(missing_ok=True)
        except OSError:
            pass


if __name__ == '__main__':
    main()

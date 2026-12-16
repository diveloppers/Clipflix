import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Make pipeline importable without job.json
ROOT = Path(__file__).resolve().parents[1]
PIPE = ROOT / 'pipeline'
sys.path.insert(0, str(PIPE))

import pipeline  # noqa: E402


def run(cmd):
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"cmd failed: {' '.join(cmd[:8])}\n{p.stderr[-800:]}")
    return p


def make_silent_video(path, duration=45):
    # silent audio + black video
    run([
        'ffmpeg', '-y',
        '-f', 'lavfi', '-i', f'color=c=black:s=320x240:d={duration}',
        '-f', 'lavfi', '-i', f'anullsrc=r=44100:cl=mono',
        '-t', str(duration),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest',
        str(path)
    ])


def make_loud_burst_video(path, duration=45):
    # alternating loud/silent audio: loud bursts at specific times
    # use volume expression to create bursts
    # loud for 2s every 10s
    vol_expr = "volume='if(lt(mod(t,10),2),1.0,0.0)':eval=frame"
    run([
        'ffmpeg', '-y',
        '-f', 'lavfi', '-i', f'color=c=black:s=320x240:d={duration}',
        '-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate=44100:duration={duration}',
        '-t', str(duration),
        '-af', vol_expr,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        str(path)
    ])


def assert_true(cond, msg):
    if not cond:
        raise AssertionError(msg)


def main():
    tmp = Path(tempfile.mkdtemp(prefix='clipflix-test-'))
    try:
        silent = tmp / 'silent.mp4'
        bursts = tmp / 'bursts.mp4'
        make_silent_video(silent, duration=45)
        make_loud_burst_video(bursts, duration=45)
        assert_true(silent.exists() and silent.stat().st_size > 0, 'silent video created')
        assert_true(bursts.exists() and bursts.stat().st_size > 0, 'burst video created')

        # Mock AI to unusable output and uploads/db to no-op
        def fake_llm(*args, **kwargs):
            # unusable output: missing clips / bad structure
            return {'clips': [{'start': 'nope', 'end': None, 'title': 'bad'}]}
        pipeline.llm = fake_llm
        pipeline.insert = lambda *a, **k: []
        pipeline.patch = lambda *a, **k: None
        pipeline.rest = lambda *a, **k: []
        pipeline.delete_rows = lambda *a, **k: None
        pipeline.upload_to_blob = lambda *a, **k: {'url': 'http://example.invalid/blob.mp4'}
        pipeline.cfg.update({
            'projectId': 'test-project',
            'jobId': 'test-job',
            'userId': 'test-user',
            'supabaseUrl': 'http://example.invalid',
            'supabaseKey': 'test',
            'jwt': 'test',
            'clipLen': '30-60',
            'maxClips': 3,
        })

        # --- Selection: silent video (little/no speech) ---
        segs = []  # no transcript
        words = []
        dur = 45.0
        min_l, max_l = 30.0, 60.0
        speech = pipeline.has_little_speech(segs, words, dur)
        assert_true(speech['little_speech'] is True, f"silent video should be detected as little speech: {speech}")

        clips, note = pipeline.build_fallback_clips(dur, min_l, max_l, 3, source=str(silent), segs=segs, words=words)
        assert_true(len(clips) >= 1, f'silent video must produce at least 1 clip, got {len(clips)}')
        c0 = clips[0]
        assert_true(0 <= c0['start'] < c0['end'] <= dur + 0.5, f'silent clip bounds invalid: {c0}')
        assert_true(c0['end'] - c0['start'] >= 20, f'silent clip too short: {c0}')
        assert_true('Fallback' in note or 'fallback' in note.lower(), f'note should mention fallback: {note}')
        # titles must not invent events
        for c in clips:
            t = (c.get('title') or '').lower()
            assert_true('goal' not in t and 'explosion' not in t and 'kills' not in t, f'title invents events: {c}')
        print('PASS silent selection:', json.dumps({'count': len(clips), 'clip': c0, 'note': note}, ensure_ascii=False)[:500])

        # --- Selection: loud burst video ---
        clips2, note2 = pipeline.build_fallback_clips(dur, min_l, max_l, 3, source=str(bursts), segs=segs, words=words)
        assert_true(len(clips2) >= 1, f'burst video must produce at least 1 clip, got {len(clips2)}')
        c1 = clips2[0]
        assert_true(0 <= c1['start'] < c1['end'] <= dur + 0.5, f'burst clip bounds invalid: {c1}')
        print('PASS burst selection:', json.dumps({'count': len(clips2), 'clip': c1, 'note': note2}, ensure_ascii=False)[:500])

        # --- AI unusable output normalization (real normalization code) ---
        raw = [
            {'start': 5, 'end': 20, 'title': 'Too short', 'score': 80},  # slightly short for 30-60
            {'start': 10, 'end': 90, 'title': 'Too long', 'score': 70},  # too long
            {'start': 'bad', 'end': None, 'title': 'Bad', 'score': 60},  # bad timestamps
            {'start': 2, 'end': 40, 'title': 'Ok-ish', 'score': 65},    # slightly short
        ]
        accepted, rejected = pipeline.normalize_ai_candidates(raw, 30.0, 60.0, 120.0, source='test')
        # should accept adjusted ones, reject bad timestamps
        assert_true(len(accepted) >= 2, f'expected adjusted accepted candidates, got {len(accepted)} rejected={rejected}')
        assert_true(any(r['reason'] in ('invalid_or_unusable_window', 'timestamp_parse_error') for r in rejected), f'bad timestamp should be rejected: {rejected}')
        for a in accepted:
            assert_true(30.0 - 0.6 <= (a['end'] - a['start']) <= 60.5, f'accepted clip not adjusted to range: {a}')
        print('PASS normalization:', json.dumps({'accepted': len(accepted), 'rejected': len(rejected)}))

        # --- Render: real render code on silent video ---
        out = tmp / 'out_silent.mp4'
        # render_clip(source, cs, ce, words, hook_text, options, out_name, idx, subs_ok, fmt, caption_state, caption_words)
        pipeline.render_clip(str(silent), c0['start'], c0['end'], [], '', {'hookOverlay': False, 'smartReframe': False, 'jumpCuts': False}, str(out), 0, False, fmt='9:16', caption_state={'warnings': []}, caption_words=[])
        assert_true(out.exists() and out.stat().st_size > 1000, f'rendered silent clip missing/empty: {out}')
        # verify duration with ffprobe
        probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', str(out)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        out_dur = float((probe.stdout or '0').strip() or 0)
        assert_true(out_dur > 1, f'rendered clip duration too small: {out_dur}')
        print(f'PASS render silent: {out.stat().st_size} bytes, {out_dur:.2f}s')

        # --- Render: real render code on burst video ---
        out2 = tmp / 'out_burst.mp4'
        pipeline.render_clip(str(bursts), c1['start'], c1['end'], [], '', {'hookOverlay': False, 'smartReframe': False, 'jumpCuts': False}, str(out2), 1, False, fmt='9:16', caption_state={'warnings': []}, caption_words=[])
        assert_true(out2.exists() and out2.stat().st_size > 1000, f'rendered burst clip missing/empty: {out2}')
        probe2 = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', str(out2)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        out_dur2 = float((probe2.stdout or '0').strip() or 0)
        assert_true(out_dur2 > 1, f'rendered burst clip duration too small: {out_dur2}')
        print(f'PASS render burst: {out2.stat().st_size} bytes, {out_dur2:.2f}s')

        print('ALL TESTS PASSED')
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()

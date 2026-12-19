#!/usr/bin/env python3
"""Mocks-only tests for optional voice in the pipeline.

Covers: a quota error never marks the project failed, the error is stored for
the banner, and adding voice later on an FFmpeg render remuxes with video copy.
"""
import json
import os
import re
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PIPE = os.path.join(ROOT, 'pipeline', 'pipeline.py')
SRC = open(PIPE, 'r', encoding='utf-8').read()


def extract_func(name):
    m = re.search(rf'^def {re.escape(name)}\(.*?\n(?=def |\Z)', SRC, re.M | re.S)
    if not m:
        raise SystemExit(f'missing function {name}')
    return m.group(0)


def load_voice_helpers():
    ns = {'time': time}
    for name in ['voice_error_patch', 'voice_prior_status']:
        exec(extract_func(name), ns)
    ns['VOICE_TRANSIENT_STATUSES'] = {'queued', 'fetching', 'downloading', 'transcribing', 'analyzing', 'rendering', 'scripting', 'imaging', 'voicing'}
    return ns


def test_quota_error_never_fails_project():
    ns = load_voice_helpers()
    voice_error_patch = ns['voice_error_patch']
    options = {'outputType': 'animation', 'voiceover': {'enabled': True}}
    body = voice_error_patch(options, options['voiceover'], 'ElevenLabs TTS error (429): quota_exceeded', 1234)
    assert 'status' not in body, body
    assert body.get('error') is None
    vo = body['options']['voiceover']
    assert 'quota_exceeded' in vo['lastError']
    assert isinstance(vo['lastErrorAt'], int) and vo['lastErrorAt'] > 0
    assert vo['lastCharsUsed'] == 1234
    # The original options are not mutated.
    assert 'lastError' not in options['voiceover']
    print('ok quota error never fails project')


def test_voice_failure_restores_meaningful_status():
    ns = load_voice_helpers()
    prior = ns['voice_prior_status']
    assert prior({'status': 'voicing', 'storyboard': {'scenes': [{'id': 's1'}]}}) == 'storyboard_ready'
    assert prior({'status': 'rendering', 'storyboard': {'scenes': [{'id': 's1', 'render_path': 'x'}]}}) == 'done'
    assert prior({'status': 'failed', 'storyboard': {'scenes': [{'id': 's1'}]}}) == 'failed'
    assert prior({'status': 'done', 'storyboard': {'scenes': [{'id': 's1'}]}}) == 'done'
    print('ok voice failure restores meaningful status')


def test_no_voice_failure_raise_in_pipeline():
    assert 'raise RuntimeError(err_msg)' not in SRC
    assert 'status\': \'failed\'' not in SRC.split('def story_voice_main')[1].split('def story_render_main')[0]
    # Recovery is exposed in the UI.
    project_page = open(os.path.join(ROOT, 'app', 'project', '[id]', 'page.js'), encoding='utf-8').read()
    assert 'Continue without voice' in project_page
    print('ok no voice failure raise in pipeline')


def test_silent_render_keeps_storyboard():
    # A failed voice step stores the error and returns without touching scenes.
    voice_main = SRC.split('def story_voice_main')[1].split('def story_render_main')[0]
    assert 'voice_error_patch' in voice_main
    assert "status': prior_status or 'storyboard_ready'" in voice_main
    assert "sc['duration_actual'] = float(sc.get('duration_est') or 4.0)" in SRC
    print('ok silent render keeps storyboard')


def load_apply_voiceover():
    ns = {
        'os': os,
        'ffmpeg_bin': lambda: 'ffmpeg',
        'log': lambda *a, **k: None,
        'safe_msg': lambda e: str(e),
    }
    calls = []

    def run_cmd(cmd, capture=True, timeout=None, check=False):
        calls.append(cmd)
        tmp = cmd[-1]
        with open(tmp, 'wb') as f:
            f.write(b'fake-mp4')
        return 0, '', ''

    ns['run_cmd'] = run_cmd
    exec(extract_func('apply_voiceover_audio'), ns)
    return ns['apply_voiceover_audio'], calls


def test_ffmpeg_voice_later_remux_copies_video():
    apply_voiceover_audio, calls = load_apply_voiceover()
    with tempfile.TemporaryDirectory() as d:
        video = os.path.join(d, 'clip.mp4')
        voice = os.path.join(d, 'voice.mp3')
        open(video, 'wb').write(b'video')
        open(voice, 'wb').write(b'voice')
        assert apply_voiceover_audio(video, voice, mix_mode='replace', voice_volume=0.9) is True
        cmd = calls[-1]
        assert '-c:v' in cmd and cmd[cmd.index('-c:v') + 1] == 'copy', cmd
        assert '1:a:0' in cmd
        # Duck mode also keeps the video stream untouched.
        assert apply_voiceover_audio(video, voice, mix_mode='duck', voice_volume=0.9) is True
        cmd2 = calls[-1]
        assert cmd2[cmd2.index('-c:v') + 1] == 'copy'
        assert 'amix=inputs=2' in ' '.join(cmd2)
    print('ok ffmpeg voice later remux copies video')


if __name__ == '__main__':
    tests = [
        test_quota_error_never_fails_project,
        test_voice_failure_restores_meaningful_status,
        test_no_voice_failure_raise_in_pipeline,
        test_silent_render_keeps_storyboard,
        test_ffmpeg_voice_later_remux_copies_video,
    ]
    failed = 0
    for t in tests:
        try:
            t()
        except Exception as e:
            failed += 1
            print('FAIL', t.__name__, e)
    print(f'{"FAIL" if failed else "PASS"} {len(tests)-failed}/{len(tests)}')
    sys.exit(1 if failed else 0)

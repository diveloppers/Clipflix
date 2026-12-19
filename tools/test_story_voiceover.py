#!/usr/bin/env python3
import json
import os
import re
import sys
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PIPE = os.path.join(ROOT, 'pipeline', 'pipeline.py')
SRC = open(PIPE, 'r', encoding='utf-8').read()


def extract_func(name):
    m = re.search(rf'^def {re.escape(name)}\(.*?\n(?=def |\Z)', SRC, re.M | re.S)
    if not m:
        raise SystemExit(f'missing function {name}')
    return m.group(0)


ns = {'re': re, 'json': json, 'math': __import__('math'), 'time': __import__('time'), 'hashlib': __import__('hashlib'), 'Path': __import__('pathlib').Path}
# minimal globals referenced by helpers
ns['log'] = lambda *a, **k: None
ns['safe_msg'] = lambda e: str(e)
ns['cfg'] = {'projectId': 'p1', 'userId': 'u1', 'supabaseUrl': 'https://example.supabase.co', 'supabaseKey': 'k', 'jwt': 'j'}
ns['BUCKET'] = 'clips'
ns['insert'] = lambda *a, **k: None
ns['normalize_lang_code'] = lambda v: (str(v).strip().lower().split('-')[0] if v and str(v).strip().lower() not in ('auto','detect','automatic','none','null','unknown') else None)

for fn in ['_alignment_to_word_timings', '_approx_word_timings', '_story_log_elevenlabs']:
    exec(extract_func(fn), ns)

alignment_to_word_timings = ns['_alignment_to_word_timings']
approx_word_timings = ns['_approx_word_timings']


def test_alignment_to_word_timings_basic():
    alignment = {
        'characters': list('Hello world'),
        'character_start_times_seconds': [0.0,0.05,0.1,0.15,0.2,0.25,0.3,0.35,0.4,0.5,0.6],
        'character_end_times_seconds':   [0.05,0.1,0.15,0.2,0.25,0.3,0.35,0.4,0.5,0.6,0.7],
    }
    words = alignment_to_word_timings(alignment, 'Hello world')
    assert len(words) == 2
    assert words[0]['word'] == 'Hello'
    assert words[1]['word'] == 'world'
    assert words[0]['start'] == 0.0
    assert words[0]['end'] > words[0]['start']
    assert words[1]['start'] >= words[0]['end'] - 0.001
    print('ok alignment basic')


def test_alignment_empty():
    assert alignment_to_word_timings(None) == []
    assert alignment_to_word_timings({}) == []
    print('ok alignment empty')


def test_approx_word_timings():
    words = approx_word_timings('one two three four', 2.0)
    assert len(words) == 4
    assert words[0]['start'] == 0.0
    assert abs(words[-1]['end'] - 2.0) < 0.01
    # monotonic
    for i in range(1, len(words)):
        assert words[i]['start'] >= words[i-1]['start']
        assert words[i]['end'] >= words[i]['start']
    print('ok approx timings')


def test_no_silent_skip_guard_present():
    # A voice problem is recorded and the project keeps its status: it must
    # never be marked failed or stop the render.
    assert "Voiceover failed for scene" in SRC
    assert "raise RuntimeError(err_msg)" not in SRC
    assert "lastError" in SRC
    assert "Voiceover is enabled but ELEVENLABS_API_KEY is missing" in SRC
    # must not contain the old silent fallback pattern that hid the error
    assert "voice failed for scene {i+1}: ' + safe_msg(e))\n                sc['audio_path'] = None" not in SRC
    print('ok no silent skip guard')


def test_story_voice_main_exists_and_routes():
    assert 'def story_voice_main()' in SRC
    assert "elif stage == 'story_voice':\n        return story_voice_main()" in SRC
    assert "stage == 'story_voice_render'" in SRC
    print('ok story voice routing')


def test_handoff_uses_real_timings():
    # handoff should prefer word timings from alignment
    assert "meta.get('word_timings')" in SRC
    assert "prefer real audio alignment" in SRC.lower()
    print('ok handoff uses real timings')


def test_audio_upload_path():
    assert "story/audio/scene_" in SRC
    print('ok audio upload path')



def _load_funcs():
    # Exec a minimal slice of pipeline for behavioral tests.
    g = {
        're': re, 'json': json, 'time': __import__('time'), 'hashlib': __import__('hashlib'),
        'base64': __import__('base64'), 'os': os, 'math': __import__('math'),
        'Path': __import__('pathlib').Path,
    }
    g['log'] = lambda *a, **k: None
    g['safe_msg'] = lambda e: str(e)
    g['cfg'] = {'projectId': 'p1', 'userId': 'u1', 'supabaseUrl': 'https://example.supabase.co', 'supabaseKey': 'k', 'jwt': 'j', 'elevenlabsKey': 'test-key'}
    g['BUCKET'] = 'clips'
    g['insert'] = lambda *a, **k: None
    g['normalize_lang_code'] = lambda v: (str(v).strip().lower().split('-')[0] if v and str(v).strip().lower() not in ('auto','detect','automatic','none','null','unknown') else None)
    g['ffprobe_bin'] = lambda: 'ffprobe'
    g['ffmpeg_bin'] = lambda: 'ffmpeg'
    g['run_cmd'] = lambda *a, **k: (1, '', '')
    g['requests'] = types.SimpleNamespace()
    g['elevenlabs_key'] = lambda: g['cfg'].get('elevenlabsKey','')
    g['DEFAULT_PREMADE_VOICE_IDS'] = ['pNInz6obpgDQGcFmaJgB','21m00Tcm4TlvDq8ikWAM','EXAVITQu4vr4xnSDxMaL']
    g['DEFAULT_PREMADE_VOICE_NAMES'] = {'pNInz6obpgDQGcFmaJgB':'Adam','21m00Tcm4TlvDq8ikWAM':'Rachel','EXAVITQu4vr4xnSDxMaL':'Bella'}
    g['ELEVEN_VOICE_SETTINGS'] = {'stability': 0.5, 'similarity_boost': 0.8, 'style': 0.0, 'use_speaker_boost': True, 'speed': 1.0}
    g['ELEVEN_MODEL_PRIORITY'] = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5']
    # extract needed defs
    names = [
        '_eleven_settings_for_model','elevenlabs_model_candidates','_elevenlabs_error_from_response',
        'elevenlabs_tts_bytes','elevenlabs_tts_with_timestamps','_alignment_to_word_timings',
        '_approx_word_timings','elevenlabs_tts_with_fallback','elevenlabs_pick_premade_fallback',
        'elevenlabs_fetch_voices','_norm_voice_gender','_voice_allowed_for_app','_map_voice_for_pick',
    ]
    for name in names:
        if f"def {name}(" in SRC:
            exec(extract_func(name), g)
    return g


def test_missing_key_fails():
    g = _load_funcs()
    g['cfg']['elevenlabsKey'] = ''
    try:
        g['elevenlabs_tts_bytes']('hi', 'voice1')
        raise AssertionError('should have failed')
    except Exception as e:
        assert 'Missing ELEVENLABS_API_KEY' in str(e)
    print('ok missing key fails')


def test_quota_error_surfaces():
    g = _load_funcs()
    class R:
        ok = False
        status_code = 429
        text = '{"detail":{"message":"quota exceeded"}}'
        content = b'{"detail":{"message":"quota exceeded"}}'
        def json(self):
            return json.loads(self.text)
    def fake_post(*a, **k):
        return R()
    g['requests'].post = fake_post
    g['requests'].get = lambda *a, **k: types.SimpleNamespace(ok=True, json=lambda: [], text='[]')
    try:
        g['elevenlabs_tts_bytes']('hello', 'voice1')
        raise AssertionError('should have raised')
    except Exception as e:
        assert '429' in str(e)
        assert 'quota' in str(e).lower()
    print('ok quota error surfaces')


def test_blocked_voice_fallback():
    g = _load_funcs()
    calls = []
    class RBad:
        ok = False
        status_code = 400
        text = '{"detail":{"message":"voice not available on free plan"}}'
        content = b'{"detail":{"message":"voice not available on free plan"}}'
        def json(self):
            return json.loads(self.text)
    class RGood:
        ok = True
        status_code = 200
        text = ''
        content = b'ID3FAKEAUDIO'
        def json(self):
            return {'audio_base64': __import__('base64').b64encode(b'ID3FAKEAUDIO').decode(), 'alignment': {'characters':['H','i'], 'character_start_times_seconds':[0.0,0.1], 'character_end_times_seconds':[0.1,0.2]}}
    def fake_post(url, *a, **k):
        calls.append(url)
        # first voice fails, fallback voice succeeds
        if '/voice_bad/' in url or url.endswith('/voice_bad'):
            return RBad()
        return RGood()
    g['requests'].post = fake_post
    g['requests'].get = lambda *a, **k: types.SimpleNamespace(ok=True, json=lambda: [], text='[]', status_code=200)
    # avoid model lookup network
    g['elevenlabs_model_candidates'] = lambda lang=None: ['eleven_multilingual_v2']
    voices_cache = [
        {'voice_id': 'voice_bad', 'name': 'Bad', 'labels': {'gender': 'male'}, 'category': 'premade'},
        {'voice_id': 'pNInz6obpgDQGcFmaJgB', 'name': 'Adam', 'labels': {'gender': 'male'}, 'category': 'premade'},
    ]
    audio, used_voice, used_name, warn, alignment, model = g['elevenlabs_tts_with_fallback'](
        'Hi', 'voice_bad', voices_cache, model_id='eleven_multilingual_v2', language_code='en', gender='male', want_timestamps=True
    )
    assert audio == b'ID3FAKEAUDIO'
    assert used_voice != 'voice_bad'
    assert warn and 'premade voice' in warn.lower()
    assert alignment is not None
    print('ok blocked voice fallback')


def test_success_with_timestamps():
    g = _load_funcs()
    class RGood:
        ok = True
        status_code = 200
        text = ''
        content = b''
        def json(self):
            return {'audio_base64': __import__('base64').b64encode(b'ID3OK').decode(), 'alignment': {'characters':['O','k'], 'character_start_times_seconds':[0.0,0.1], 'character_end_times_seconds':[0.1,0.2]}}
    g['requests'].post = lambda *a, **k: RGood()
    g['requests'].get = lambda *a, **k: types.SimpleNamespace(ok=True, json=lambda: [], text='[]', status_code=200)
    g['elevenlabs_model_candidates'] = lambda lang=None: ['eleven_multilingual_v2']
    audio, used_voice, used_name, warn, alignment, model = g['elevenlabs_tts_with_fallback'](
        'Ok', 'voice1', [], model_id='eleven_multilingual_v2', language_code='en', want_timestamps=True
    )
    assert audio == b'ID3OK'
    assert used_voice == 'voice1'
    assert warn is None
    assert alignment['characters'] == ['O','k']
    print('ok success with timestamps')


if __name__ == '__main__':
    tests = [
        test_alignment_to_word_timings_basic,
        test_alignment_empty,
        test_approx_word_timings,
        test_no_silent_skip_guard_present,
        test_story_voice_main_exists_and_routes,
        test_handoff_uses_real_timings,
        test_audio_upload_path,
        test_missing_key_fails,
        test_quota_error_surfaces,
        test_blocked_voice_fallback,
        test_success_with_timestamps,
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

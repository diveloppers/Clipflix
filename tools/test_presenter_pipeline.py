import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))

import pipeline  # noqa: E402


def assert_true(cond, msg):
    if not cond:
        raise AssertionError(msg)


def main():
    # Over 3 minutes: presenter is disabled.
    p = pipeline.normalize_presenter_config({'enabled': True}, 181, '9:16')
    assert_true(p['enabled'] is False, 'presenter must be disabled over 3 minutes')
    assert_true('3 minutes' in p['disabledReason'], 'disabled reason is honest')

    # Ids are validated against the allowlist.
    p = pipeline.normalize_presenter_config({'enabled': True, 'character': 'mickey', 'position': 'side', 'size': 'XXL'}, 20, '9:16')
    assert_true(p['character'] == 'mascot' and p['position'] == 'bottom-right' and p['size'] == 'M', f'bad ids normalized: {p}')

    # Script length follows ~2.5 words/second.
    good = ' '.join(['word'] * 40)
    long = ' '.join(['word'] * 90)
    ok, words, mx, _ = pipeline.validate_explainer_script(good, 20, 'en')
    assert_true(ok and words == 40 and mx == 50, f'40 words fit 20s: {words}/{mx}')
    ok2, words2, _, reason = pipeline.validate_explainer_script(long, 20, 'en')
    assert_true(not ok2 and 'Too long' in reason, f'90 words rejected: {words2} {reason}')

    # Alignment -> speech windows for ducking.
    alignment = {
        'characters': ['h', 'i', ' ', 'y', 'o'],
        'character_start_times_seconds': [0, 0.05, 0.1, 0.6, 0.65],
        'character_end_times_seconds': [0.05, 0.1, 0.6, 0.65, 0.7],
    }
    windows = pipeline._speech_windows_from_alignment(alignment, pad=0.05, min_gap=0.1)
    assert_true(len(windows) == 2, f'expected 2 speech windows, got {windows}')

    # Voice generation with mocks: no network, no real secrets.
    pipeline.elevenlabs_key = lambda: 'test-key'
    pipeline.elevenlabs_fetch_voices = lambda: [{'voice_id': 'v1', 'name': 'Test Voice', 'labels': {'gender': 'female'}}]
    pipeline.pick_voice_with_llm = lambda *a, **k: ('v1', 'mock reason', 'Test Voice', None)
    pipeline.elevenlabs_best_model = lambda *a, **k: 'eleven_multilingual_v2'
    pipeline.elevenlabs_tts_with_fallback = lambda *a, **k: (
        b'mp3-bytes', 'v1', 'Test Voice', None, alignment, 'eleven_multilingual_v2',
    )
    uploaded = {}
    pipeline.storage_put = lambda local, path, content_type='', **kw: uploaded.setdefault(path, True)
    pipeline.llm = lambda *a, **k: {'script': 'This clip explains the main idea in one short line.'}
    pipeline.cfg.update({'userId': 'user-1', 'projectId': 'proj-1'})

    out = pipeline.prepare_presenter_for_clip(
        {'enabled': True, 'mode': 'explainer', 'character': 'robot'},
        duration_s=20,
        clip_id='clip-1',
        words=[{'w': 'hello', 's': 0, 'e': 0.3}],
        language='en',
        caption_language='original',
        options={'voiceover': {}},
    )
    assert_true(out['enabled'] is True, 'presenter stays enabled')
    assert_true(out['script'].startswith('This clip'), f'script generated: {out["script"]}')
    assert_true(out['voice'] and out['voice']['audioUrl'].startswith('user-1/avatars/'), f'voice stored under avatars: {out.get("voice")}')
    assert_true(out['voice']['alignment'] is not None, 'alignment is kept for lip sync')
    assert_true(out['voice']['alignment']['startTimes'][0] == 0, 'alignment is normalized to startTimes')
    assert_true(len(out['duck']['windows']) == 2, f'duck windows from alignment: {out["duck"]}')
    assert_true(any(k in uploaded for k in uploaded), 'audio uploaded once')

    # Narrator mode never creates a second voice.
    narr = pipeline.prepare_presenter_for_clip({'enabled': True, 'mode': 'narrator'}, duration_s=20, clip_id='c2', words=[], language='en', caption_language='original', options={})
    assert_true(narr['voice'] is None, 'narrator has no extra voice')
    assert_true(narr['duck']['windows'] == [], 'narrator does not duck')

    print('PASS presenter pipeline: script validation, alignment windows, mocked voice, narrator mode')


if __name__ == '__main__':
    main()

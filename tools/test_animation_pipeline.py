import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))

import pipeline  # noqa: E402


def assert_true(cond, msg):
    if not cond:
        raise AssertionError(msg)


def main():
    # Safety mirrors the JS check.
    assert_true(pipeline._animation_safety_check('How volcanoes work') is True, 'normal topic allowed')
    for bad in ('explicit porn scene', 'gory decapitation', 'nazi hate speech', 'doxx and stalk him'):
        try:
            pipeline._animation_safety_check(bad)
            raise AssertionError('safety should refuse: ' + bad)
        except RuntimeError:
            pass

    assert_true(len(pipeline.ANIMATION_SFX_NAMES) == 12, '12 sound effects')
    with tempfile.TemporaryDirectory() as tmp:
        for name in pipeline.ANIMATION_SFX_NAMES:
            path = str(Path(tmp) / (name + '.wav'))
            pipeline.animation_sfx_wav(name, path)
            with wave.open(path, 'rb') as w:
                assert_true(w.getnchannels() == 1, name + ' mono')
                assert_true(w.getsampwidth() == 2, name + ' 16-bit')
                assert_true(w.getframerate() == 22050, name + ' 22050 Hz')
                expected = max(1, int(22050 * pipeline.ANIMATION_SFX_SECONDS[name]))
                assert_true(w.getnframes() == expected, f'{name} frames {w.getnframes()} == {expected}')
            first = Path(path).read_bytes()
            pipeline.animation_sfx_wav(name, path)
            assert_true(Path(path).read_bytes() == first, name + ' is deterministic')

        # Samples stay in range.
        rnd = pipeline._random.Random('range')
        for name in pipeline.ANIMATION_SFX_NAMES:
            dur = pipeline.ANIMATION_SFX_SECONDS[name]
            for i in range(0, 60):
                t = dur * i / 60.0
                v = pipeline._animation_sfx_sample(name, t, dur, rnd)
                assert_true(-1.0 <= v <= 1.0, f'{name} sample in range: {v}')

        # Ambient music: six moods, exact 8 second loop, deterministic.
        assert_true(pipeline.ANIMATION_MUSIC_MOODS == ['calm', 'tense', 'epic', 'sad', 'curious', 'upbeat'], 'six music moods')
        assert_true(pipeline.ANIMATION_MUSIC_LOOP_SECONDS == 8, 'music loop is 8 seconds')
        for mood in pipeline.ANIMATION_MUSIC_MOODS:
            path = str(Path(tmp) / ('music_' + mood + '.wav'))
            pipeline.animation_music_wav(mood, path)
            with wave.open(path, 'rb') as w:
                assert_true(w.getnchannels() == 1, mood + ' mono')
                assert_true(w.getframerate() == pipeline.ANIMATION_MUSIC_SR, mood + ' sample rate')
                assert_true(w.getnframes() == pipeline.ANIMATION_MUSIC_SR * pipeline.ANIMATION_MUSIC_LOOP_SECONDS, mood + ' loop length')
            first = Path(path).read_bytes()
            pipeline.animation_music_wav(mood, path)
            assert_true(Path(path).read_bytes() == first, mood + ' music is deterministic')
            rnd_m = pipeline._random.Random('music-test')
            for i in range(0, 120):
                t = pipeline.ANIMATION_MUSIC_LOOP_SECONDS * i / 120.0
                v = pipeline._animation_music_sample(mood, t, rnd_m)
                assert_true(-1.0 <= v <= 1.0, f'{mood} music sample in range: {v}')

    print('\nall animation pipeline tests passed')


if __name__ == '__main__':
    main()

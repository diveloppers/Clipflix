#!/usr/bin/env python3
"""Audio level verification and mix settings (mocked ffmpeg, no render)."""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = open(os.path.join(ROOT, 'pipeline', 'pipeline.py'), 'r', encoding='utf-8').read()


def extract_func(name):
    m = re.search(rf'^def {re.escape(name)}\(.*?\n(?=def |\Z)', SRC, re.M | re.S)
    if not m:
        raise SystemExit(f'missing function {name}')
    return m.group(0).split('\n\n\n')[0]


ns = {
    'run_cmd': lambda *a, **k: (0, '', 'mean_volume: -18.2 dB\nmax_volume: -1.0 dB'),
    'ffmpeg_bin': lambda: 'ffmpeg',
    'log': lambda *_: None,
    'safe_msg': lambda e: str(e),
    're': re,
}
exec(extract_func('audio_levels'), ns)
levels = ns['audio_levels']('scene.mp3')
assert levels['mean_db'] == -18.2, levels
assert levels['max_db'] == -1.0, levels

# The mix must normalise narration, keep SFX ~10 dB lower, duck and limit.
assert 'loudnorm=I=-16' in SRC
assert 'volume=0.10' in SRC
assert 'sidechaincompress' in SRC
assert 'alimiter=limit=0.95' in SRC
print('audio levels and mix settings test passed')

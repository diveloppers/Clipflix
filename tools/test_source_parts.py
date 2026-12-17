#!/usr/bin/env python3
"""Test 150 MB source splitting into 32 MB parts, joining, size-aware encoding, and legacy refs."""
import hashlib
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPE = ROOT / 'pipeline'
sys.path.insert(0, str(PIPE))

import pipeline  # noqa: E402


def main():
    old_cwd = os.getcwd()
    tmp = Path(tempfile.mkdtemp(prefix='clipflix-150mb-'))
    os.chdir(tmp)
    try:
        big = tmp / 'movie.bin'
        size = 150 * 1024 * 1024
        chunk = bytes(range(256)) * (1024 * 1024 // 256)  # 1 MB pattern
        h = hashlib.sha256()
        with open(big, 'wb') as f:
            left = size
            while left > 0:
                part = chunk[:min(len(chunk), left)]
                f.write(part)
                h.update(part)
                left -= len(part)
        parts = pipeline.split_local_file(str(big))
        assert len(parts) == 5, [p['size'] for p in parts]
        assert all(p['size'] <= 32 * 1024 * 1024 for p in parts), [p['size'] for p in parts]
        assert sum(p['size'] for p in parts) == size
        dest = tmp / 'joined.bin'
        pipeline.join_local_parts(parts, str(dest))
        assert dest.stat().st_size == size
        h2 = hashlib.sha256()
        with open(dest, 'rb') as f:
            while True:
                b = f.read(1024 * 1024)
                if not b:
                    break
                h2.update(b)
        assert h.hexdigest() == h2.hexdigest(), 'joined bytes differ from original'
        print('PASS 150 MB split into 5x32 MB parts and joined byte-for-byte')

        # Size-aware encode plans: resolution steps down with bitrate, target formula 46 MB minus audio.
        p1080 = pipeline.encoding_plan(60)
        assert p1080['height'] == 1080 and p1080['video_kbps'] >= 2500, p1080
        p720 = pipeline.encoding_plan(240)
        assert p720['height'] == 720, p720
        p540 = pipeline.encoding_plan(400)
        assert p540['height'] == 540, p540
        p480 = pipeline.encoding_plan(1800)
        assert p480['height'] == 480, p480
        dur = 400.0
        expected = int((46 * 1024 * 1024 * 8 / dur) / 1000) - 128
        assert abs(pipeline.encoding_plan(dur)['video_kbps'] - expected) <= 2
        assert pipeline.OUTPUT_LIMIT_BYTES == 48 * 1024 * 1024
        print('PASS duration-derived bitrate + 1080/720/540/480 resolution ladder')

        # Legacy Blob source never crashes and gives the clear re-upload message.
        pipeline.cfg['sourceParts'] = []
        pipeline.cfg['sourceBlobUrl'] = 'https://abc.public.blob.vercel-storage.com/old.mp4'
        try:
            pipeline.source_ref()
            raise AssertionError('legacy source must raise')
        except RuntimeError as e:
            assert 'suspended Blob store' in str(e) and 'upload it again' in str(e), e
        print('PASS legacy Blob source shows clear upload-again message')
    finally:
        os.chdir(old_cwd)
        for p in tmp.glob('*'):
            try: p.unlink()
            except Exception: pass
        try: tmp.rmdir()
        except Exception: pass


if __name__ == '__main__':
    main()

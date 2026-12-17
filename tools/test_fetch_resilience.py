#!/usr/bin/env python3
"""Tests for faster/resumable fetch: 1080p cap, parallel fragments, multipart upload, saved stages."""
import os
import sys
import tempfile
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPE = ROOT / 'pipeline'
sys.path.insert(0, str(PIPE))
os.chdir(PIPE)

import pipeline  # noqa: E402


def main():
    # 1) Download format must be capped at 1080p even if 4K was selected, and use parallel fragments.
    opts = pipeline.ydl_base_opts('2160', {}, {'name': 'default'})
    assert 'height<=1080' in opts['format'], opts['format']
    assert 'height<=2160' not in opts['format'], opts['format']
    assert opts['concurrent_fragment_downloads'] >= 4, opts['concurrent_fragment_downloads']
    assert opts['continuedl'] is True and opts['nopart'] is False, opts
    assert opts['retries'] >= 5 and opts['fragment_retries'] >= 5, opts
    print('PASS yt-dlp 1080p cap + parallel fragments + resumable options')

    # 2) pick_source_file ignores partial/temp files.
    tmp = Path(tempfile.mkdtemp(prefix='clipflix-fetch-test-'))
    old_cwd = os.getcwd()
    try:
        os.chdir(tmp)
        (tmp / 'source.mp4.part').write_bytes(b'partial')
        assert pipeline.pick_source_file() is None, 'partial file must not be treated as finished source'
        (tmp / 'source.mp4').write_bytes(b'complete')
        assert pipeline.pick_source_file() == 'source.mp4'
        print('PASS pick_source_file ignores .part files')
    finally:
        os.chdir(old_cwd)

    # 3) upload_to_blob uses multipart (>=5MB parts) and retries once on part failure.
    fake_calls = {'attempts': 0, 'parts': [], 'progress': []}

    class FakeUpload:
        def __init__(self, pathname):
            self.pathname = pathname
            self.parts = []
            self.result_obj = None
        def __enter__(self):
            fake_calls['attempts'] += 1
            self.attempt = fake_calls['attempts']
            return self
        def upload_part(self, chunk, content_length=None):
            if self.attempt == 1:
                raise RuntimeError('simulated transient part failure')
            assert content_length == len(chunk)
            self.parts.append(len(chunk))
            if self.attempt == fake_calls['attempts']:
                pass
            fake_calls['parts'].append(len(chunk))
            # publish result only after exit (mimic SDK)
        @property
        def result(self):
            if self.result_obj is None:
                raise RuntimeError('result available only after exit')
            return self.result_obj
        def __exit__(self, exc_type, exc, tb):
            if exc_type is None:
                self.result_obj = types.SimpleNamespace(url='https://blob.test/source.mp4', pathname=self.pathname)

    class FakeBlobSync:
        @staticmethod
        def multipart_upload_blob(pathname, **kwargs):
            return FakeUpload(pathname)
        @staticmethod
        def put_blob(pathname, data, **kwargs):
            return types.SimpleNamespace(url='https://blob.test/' + pathname, pathname=pathname)

    fake_vercel = types.ModuleType('vercel')
    fake_blob_pkg = types.ModuleType('vercel.blob')
    fake_blob_pkg.sync = FakeBlobSync
    fake_vercel.blob = fake_blob_pkg
    old_modules = {k: sys.modules.get(k) for k in ('vercel', 'vercel.blob')}
    sys.modules['vercel'] = fake_vercel
    sys.modules['vercel.blob'] = fake_blob_pkg
    old_token = pipeline.cfg.get('blobToken')
    pipeline.cfg['blobToken'] = 'test-token'
    try:
        big = tmp / 'big.mp4'
        big.write_bytes(b'x' * (6 * 1024 * 1024))
        source_before = big.read_bytes()
        res = pipeline.upload_to_blob(str(big), 'sources/u/p/source.mp4', progress_cb=lambda p, t, n: fake_calls['progress'].append((p, t, n)))
        assert res['url'].startswith('https://blob.test/'), res
        assert fake_calls['attempts'] == 2, fake_calls
        assert len(fake_calls['parts']) == 2, fake_calls['parts']
        assert sum(fake_calls['parts']) == len(source_before), fake_calls['parts']
        assert len(fake_calls['progress']) == 2, fake_calls['progress']
        print('PASS multipart upload with retry + progress')
    finally:
        pipeline.cfg['blobToken'] = old_token
        for k, v in old_modules.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

    # 4) fetch_main resumes from saved downloaded stage and skips download; marks done and clears snapshot.
    patches = []
    old_rest, old_patch = pipeline.rest, pipeline.patch
    old_download, old_upload, old_probe = pipeline.download_youtube, pipeline.upload_to_blob, pipeline.probe_video
    try:
        os.chdir(tmp)
        (tmp / 'source.mp4').write_bytes(b'complete-video')
        state = {'options': {'fetchState': {'stage': 'downloaded', 'localFile': 'source.mp4', 'snapshotId': 'snap-123'}}}

        def fake_rest(path, method='GET', body=None):
            if path.startswith('projects?...select=options') or 'select=options' in path:
                return [{'options': state['options']}]
            return []
        def fake_patch(table, filt, body):
            patches.append((table, filt, body))
            if table == 'projects' and 'options' in body and 'status' not in body:
                state['options'] = body['options']
        pipeline.rest = fake_rest
        pipeline.patch = fake_patch
        pipeline.download_youtube = lambda: (_ for _ in ()).throw(AssertionError('download must not be called on resume'))
        pipeline.probe_video = lambda path: {'duration': 1200.0, 'width': 1920, 'height': 1080}
        pipeline.upload_to_blob = lambda *a, **k: {'url': 'https://blob.test/source.mp4', 'pathname': 'sources/u/p/source.mp4'}
        pipeline.cfg.update({
            'projectId': 'p1', 'jobId': 'j1', 'userId': 'u1', 'sourceType': 'youtube',
            'sourceUrl': 'https://youtube.com/watch?v=x', 'options': state['options'],
        })
        pipeline.fetch_main()
        project_updates = [b for t, f, b in patches if t == 'projects']
        assert any(b.get('status') == 'fetched' for b in project_updates), project_updates
        fetched = [b for b in project_updates if b.get('status') == 'fetched'][-1]
        fs = fetched['options']['fetchState']
        assert fs['stage'] == 'done', fs
        assert 'snapshotId' not in fs, fs
        assert fetched['source_blob_url'] == 'https://blob.test/source.mp4', fetched
        print('PASS fetch resumes from downloaded stage saved by snapshot')
    finally:
        pipeline.rest, pipeline.patch = old_rest, old_patch
        pipeline.download_youtube, pipeline.upload_to_blob, pipeline.probe_video = old_download, old_upload, old_probe
        os.chdir(old_cwd)

    # 5) Self-stop SIGTERM must not overwrite the real result/error.
    failed_calls = []
    old_fail, old_exit = pipeline._fail_run, pipeline.os._exit
    try:
        pipeline._fail_run = lambda msg: failed_calls.append(msg)
        pipeline.os._exit = lambda code: (_ for _ in ()).throw(SystemExit(code))
        pipeline.SHUTTING_DOWN = True
        try:
            pipeline._handle_signal(15, None)
        except SystemExit as se:
            assert se.code == 0, se.code
        assert failed_calls == [], failed_calls
        print('PASS self-stop SIGTERM does not overwrite DB with failure')
    finally:
        pipeline._fail_run, pipeline.os._exit = old_fail, old_exit
        pipeline.SHUTTING_DOWN = False

    print('ALL FETCH RESILIENCE TESTS PASSED')


if __name__ == '__main__':
    main()

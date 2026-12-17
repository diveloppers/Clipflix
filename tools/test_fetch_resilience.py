#!/usr/bin/env python3
"""Tests for faster/resumable fetch: 1080p cap, parallel fragments, 32 MB source parts, saved stages."""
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

    # 3) source parts are 32 MB, upload to the private 'sources' bucket, and join back byte-for-byte.
    tmp2 = Path(tempfile.mkdtemp(prefix='clipflix-parts-test-'))
    old_cwd2 = os.getcwd()
    os.chdir(tmp2)
    try:
        big = tmp2 / 'big.bin'
        payload = bytes(range(256)) * (33 * 1024 * 1024 // 256)  # 33 MB -> 2 parts
        big.write_bytes(payload)
        parts = pipeline.split_local_file(str(big))
        assert len(parts) == 2, [p['size'] for p in parts]
        assert parts[0]['size'] == pipeline.SOURCE_PART_BYTES, parts[0]['size']
        joined = tmp2 / 'joined.bin'
        pipeline.join_local_parts(parts, str(joined))
        assert joined.read_bytes() == payload
        assert pipeline.SOURCE_PART_BYTES == 32 * 1024 * 1024
        puts = []
        old_put = pipeline.storage_put
        pipeline.cfg.update({'userId': 'u1', 'supabaseUrl': 'http://example.invalid', 'supabaseKey': 'k', 'jwt': 'j'})
        pipeline.storage_put = lambda local, path, content_type='application/octet-stream', **kw: puts.append((path, kw.get('bucket'), os.path.getsize(local))) or {'path': path}
        try:
            up = pipeline.upload_source_parts(parts, 'p1')
            assert len(up['parts']) == 2 and up['size'] == len(payload), up
            assert up['parts'][0]['path'] == 'u1/p1/part-0001', up
            assert up['parts'][0]['size'] == pipeline.SOURCE_PART_BYTES
            assert all(kw[1] == 'sources' for kw in puts), puts
        finally:
            pipeline.storage_put = old_put
        print('PASS 32 MB source parts upload to private sources bucket + exact join')

        # Missing part fails early with a clear message.
        old_dl = pipeline.storage_download
        pipeline.storage_download = lambda *a, **k: (_ for _ in ()).throw(RuntimeError('HTTP 404'))
        try:
            try:
                pipeline.download_source_to_local(up['parts'], 'joined2.bin')
                raise AssertionError('missing part must fail')
            except RuntimeError as e:
                assert 'stored source part is missing' in str(e).lower(), e
        finally:
            pipeline.storage_download = old_dl
        print('PASS missing source part fails early with clear message')
    finally:
        os.chdir(old_cwd2)

    # 4) fetch_main resumes from saved downloaded stage and skips download; stores source_parts.
    patches = []
    old_rest, old_patch = pipeline.rest, pipeline.patch
    old_download, old_upload, old_probe = pipeline.download_youtube, pipeline.upload_source_parts, pipeline.probe_video
    old_budget = pipeline.ensure_storage_budget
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
        pipeline.ensure_storage_budget = lambda *a, **k: None
        pipeline.upload_source_parts = lambda parts, project_id, **k: {'parts': [
            {'path': f'u1/{project_id}/part-{i+1:04d}', 'size': p['size']} for i, p in enumerate(parts)
        ], 'size': sum(p['size'] for p in parts)}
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
        assert fetched.get('source_parts'), fetched
        assert 'source_blob_url' not in fetched, fetched
        print('PASS fetch resumes from downloaded stage saved by snapshot (source_parts)')
    finally:
        pipeline.rest, pipeline.patch = old_rest, old_patch
        pipeline.download_youtube, pipeline.upload_source_parts, pipeline.probe_video = old_download, old_upload, old_probe
        pipeline.ensure_storage_budget = old_budget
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

#!/usr/bin/env python3
"""Mocked tests for the per-clip editor raw cut + atomic output swap.

Run from the repo root: python3 tools/test_editor_swap.py
No network, database or Supabase calls are made.
"""
import importlib.util
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPELINE = ROOT / 'pipeline' / 'pipeline.py'


def load_pipeline():
    spec = importlib.util.spec_from_file_location('clipflix_pipeline_test', PIPELINE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.cfg = {'userId': 'user-1', 'projectId': 'proj-1', 'jobId': 'job-1'}
    return mod


def make_clip():
    return {
        'id': 'clip-1',
        'status': 'ready',
        'output_path': 'user-1/proj-1/clip_1_9x16.mp4',
        'outputs': {
            '9:16': {'storage': 'supabase', 'path': 'user-1/proj-1/clip_1_9x16.mp4'},
        },
        'thumbnail_path': 'user-1/proj-1/thumb_clip-1.jpg',
        'render_version': 3,
    }


def install_fakes(mod, row, files, fail_patch=False, fail_read=False):
    state = {'patches': [], 'deletes': []}

    def fake_rest(path, method='GET', body=None):
        if 'clips?' in path and method == 'GET':
            if fail_read and len(state['patches']) > 0:
                raise RuntimeError('verification read failed')
            return [dict(row)]
        return []

    def fake_patch(table, filt, body):
        if fail_patch:
            raise RuntimeError('database unavailable')
        state['patches'].append(dict(body))
        row.update(body)

    def fake_remove(paths, bucket=None, retries=2, batch_size=100):
        state['deletes'].extend(paths)
        remaining = []
        active = set(mod.collect_clip_output_paths(row))
        for p in paths:
            if p not in active and p in files:
                files.discard(p)
            else:
                remaining.append(p)
        return {'ok': not remaining, 'failed': remaining}

    mod.rest = fake_rest
    mod.patch = fake_patch
    mod.storage_remove_verified = fake_remove
    return state


def test_collect_paths_includes_split_parts():
    mod = load_pipeline()
    paths = mod.collect_clip_output_paths({
        'output_path': 'a/main.mp4',
        'outputs': {'9:16': {'parts': [{'path': 'a/part-001.mp4'}, {'path': 'a/part-002.mp4'}]}},
    })
    assert paths == ['a/main.mp4', 'a/part-001.mp4', 'a/part-002.mp4']


def test_successful_swap_updates_version_and_deletes_only_stale_files():
    mod = load_pipeline()
    row = make_clip()
    files = set(mod.collect_clip_output_paths(row))
    new_ref = {'storage': 'supabase', 'path': 'user-1/proj-1/clip_clip-1_v4_9x16.mp4'}
    files.add(new_ref['path'])
    new_outputs = {'9:16': new_ref}
    state = install_fakes(mod, row, files)
    result = mod.swap_clip_outputs('clip-1', new_outputs, new_ref['path'], 4, '2026-01-01T00:00:00Z')
    assert result['ok'] is True
    assert row['status'] == 'ready'
    assert row['outputs'] == new_outputs
    assert row['output_path'] == new_ref['path']
    assert row['render_version'] == 4
    assert row['edited_at'] == '2026-01-01T00:00:00Z'
    assert len(state['patches']) == 1, 'swap must be a single row update'
    assert 'user-1/proj-1/clip_1_9x16.mp4' in result['removed']
    assert new_ref['path'] in files, 'new file must never be deleted'
    assert 'user-1/proj-1/clip_1_9x16.mp4' not in files


def test_failed_swap_keeps_old_working_outputs_and_deletes_nothing():
    mod = load_pipeline()
    row = make_clip()
    files = set(mod.collect_clip_output_paths(row))
    before = dict(row)
    new_ref = {'storage': 'supabase', 'path': 'user-1/proj-1/clip_clip-1_v4_9x16.mp4'}
    state = install_fakes(mod, row, files, fail_patch=True)
    try:
        mod.swap_clip_outputs('clip-1', {'9:16': new_ref}, new_ref['path'], 4, '2026-01-01T00:00:00Z')
    except RuntimeError as e:
        assert 'database unavailable' in str(e)
    else:
        raise AssertionError('failed swap should raise so the job reports the exact error')
    assert row == before, 'old outputs/status/version must be untouched'
    assert state['deletes'] == [], 'no storage deletion before the DB swap succeeds'


def test_verification_failure_keeps_old_files():
    mod = load_pipeline()
    row = make_clip()
    files = set(mod.collect_clip_output_paths(row))
    new_ref = {'storage': 'supabase', 'path': 'user-1/proj-1/clip_clip-1_v4_9x16.mp4'}
    state = install_fakes(mod, row, files, fail_read=True)
    mod.swap_clip_outputs('clip-1', {'9:16': new_ref}, new_ref['path'], 4, '2026-01-01T00:00:00Z')
    assert state['deletes'] == [], 'unverified old files must be kept'


def test_editor_stages_are_wired_into_dispatch():
    src = PIPELINE.read_text(encoding='utf-8')
    assert "stage == 'prepare_clip_raw'" in src
    assert "stage == 'clip_editor_render'" in src
    assert 'make_raw_preview_cut' in src
    assert "cfg.get('force')" in src
    assert "cfg.get('clipPlan')" in src
    assert "saved_plan['rawTrim']" in src


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith('test_')]
    for fn in tests:
        fn()
        print('PASS', fn.__name__)
    print('ALL EDITOR SWAP TESTS PASSED', len(tests))


if __name__ == '__main__':
    main()

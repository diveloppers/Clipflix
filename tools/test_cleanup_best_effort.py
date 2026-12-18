import io
import json
import types
import os

# Load just the cleanup-related functions from pipeline.py in a fake context.
SRC = open(os.path.join(os.path.dirname(__file__), '..', 'pipeline', 'pipeline.py')).read()


def load_helpers():
    g = {
        '__name__': 'test_cleanup',
        '__file__': 'pipeline.py',
        'cfg': {'projectId': 'p1', 'userId': 'u1', 'jobId': 'j1', 'supabaseUrl': 'https://example.supabase.co', 'supabaseKey': 'k', 'jwt': 'jwt'},
        'BUCKET': 'clips',
        'BLOB_HOST': 'blob.vercel-storage.com',
        'log': lambda *a: None,
        'safe_msg': lambda e: str(e),
        'requests': types.SimpleNamespace(),
        'time': __import__('time'),
        're': __import__('re'),
        'json': json,
        'math': __import__('math'),
        'os': os,
        'subprocess': __import__('subprocess'),
        'shutil': __import__('shutil'),
        'glob': __import__('glob'),
        'tempfile': __import__('tempfile'),
        'datetime': __import__('datetime'),
        'urllib': __import__('urllib'),
        'unquote': __import__('urllib.parse', fromlist=['unquote']).unquote,
        'Path': __import__('pathlib').Path,
    }
    # Provide stubs used by the functions
    g['rest'] = lambda *a, **k: []
    g['patch'] = lambda *a, **k: None
    g['delete_rows'] = lambda *a, **k: None
    g['storage_list_recursive'] = lambda *a, **k: []
    g['storage_headers'] = lambda extra=None: {}
    g['_storage_existing_sizes'] = lambda bucket, arr: {p: 1 for p in arr}
    g['_storage_remaining_paths'] = lambda bucket, arr: set()
    g['storage_remove_verified'] = None  # will set per test

    # Extract the needed function block from source.
    start = SRC.index('def _clean_storage_path')
    end = SRC.index('def is_legacy_blob')
    block = SRC[start:end]
    exec(block, g)
    return g


def test_cleanup_continues_when_delete_fails():
    g = load_helpers()
    warnings = []
    g['log'] = lambda msg: warnings.append(msg)
    g['patch'] = lambda table, filt, body: warnings.append(('patch', table, body))
    g['rest'] = lambda path, method='GET', body=None: [
        {'id': 'c1', 'project_id': 'p1', 'output_path': 'u1/p1/out.mp4', 'outputs': {'9:16': {'path': 'u1/p1/out.mp4'}}}
    ] if path.startswith('clips?') else [{'options': {}, 'storyboard': None, 'thumbnail_url': None}]
    g['storage_remove_verified'] = lambda paths, bucket='clips': {'ok': False, 'failed': list(paths)[:1], 'removed': [], 'bytes': 0}
    g['delete_rows'] = lambda *a, **k: warnings.append(('delete_rows',) + a)

    # Should NOT raise
    n = g['_delete_clip_rows_and_files']('p1', include_project_extras=False)
    assert n == 1
    assert any('continuing anyway' in str(w).lower() for w in warnings), warnings
    assert ('delete_rows', 'clips', 'project_id=eq.p1') in warnings


def test_cleanup_treats_empty_paths_as_noop():
    g = load_helpers()
    g['rest'] = lambda path, method='GET', body=None: []
    g['storage_remove_verified'] = lambda paths, bucket='clips': (_ for _ in ()).throw(AssertionError('should not be called'))
    n = g['_delete_clip_rows_and_files']('p1')
    assert n == 0


def test_story_cleanup_continues_when_delete_fails():
    g = load_helpers()
    warnings = []
    g['log'] = lambda msg: warnings.append(msg)
    g['patch'] = lambda table, filt, body: warnings.append(('patch', table, body))
    g['storage_remove_verified'] = lambda paths, bucket='clips': {'ok': False, 'failed': list(paths), 'removed': [], 'bytes': 0}
    # Should NOT raise
    g['_delete_unreferenced_story_paths']({'render_path': 'u1/p1/old.mp4'}, {'render_path': 'u1/p1/new.mp4'})
    assert any('continuing anyway' in str(w).lower() for w in warnings), warnings


if __name__ == '__main__':
    test_cleanup_continues_when_delete_fails()
    test_cleanup_treats_empty_paths_as_noop()
    test_story_cleanup_continues_when_delete_fails()
    print('ok')

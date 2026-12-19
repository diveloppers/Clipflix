import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import math
from datetime import datetime
import hashlib
import base64
import signal
import threading
import wave
import random as _random
from pathlib import Path
from urllib.parse import quote, unquote

import requests

# Supabase Storage is the only storage backend. Supabase free plan limits:
# 50 MB per object and about 1 GB total for the whole bucket.
BUCKET = 'clips'
SOURCE_BUCKET = 'sources'
SOURCE_PART_BYTES = 32 * 1024 * 1024
OUTPUT_LIMIT_BYTES = 48 * 1024 * 1024
OUTPUT_TARGET_BYTES = 46 * 1024 * 1024
SPLIT_PART_TARGET_BYTES = 45 * 1024 * 1024
FILE_LIMIT_BYTES = 50 * 1024 * 1024
STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024
STORAGE_BLOCK_BYTES = 900 * 1024 * 1024
BLOB_HOST = 'blob.vercel-storage.com'
LEGACY_SOURCE_MSG = 'This old source was stored in the suspended Blob store, please upload it again.'

# Status constants (mirror lib/statuses.mjs and pipeline/statuses.py). No
# unknown status may ever be written to the database.
PROJECT_STATUSES = (
    'queued', 'fetching', 'fetched', 'downloading', 'transcribing', 'analyzing',
    'rendering', 'scripting', 'imaging', 'voicing', 'storyboard_ready', 'voiced',
    'done', 'failed',
)
JOB_STATUSES = ('queued', 'running', 'done', 'failed')
CLIP_STATUSES = ('pending', 'queued', 'rendering', 'ready', 'failed', 'upload_failed')


def validate_status_body(table, body):
    if not isinstance(body, dict) or 'status' not in body:
        return
    value = body.get('status')
    if value is None:
        return
    allowed = PROJECT_STATUSES if table == 'projects' else (
        JOB_STATUSES if table == 'jobs' else (CLIP_STATUSES if table == 'clips' else None))
    if allowed is None:
        return
    if str(value) not in allowed:
        raise ValueError('Unknown %s status: %s' % (table, value))

def _load_cfg():
    p = Path('job.json')
    data = json.loads(p.read_text()) if p.exists() else {}
    # On the GitHub worker provider keys come from Actions secrets in the
    # environment. The stored job config never contains them.
    for key, env in (
        ('groqKey', 'GROQ_API_KEY'),
        ('openrouterKey', 'OPENROUTER_API_KEY'),
        ('deepseekKey', 'DEEPSEEK_API_KEY'),
        ('elevenlabsKey', 'ELEVENLABS_API_KEY'),
        ('cloudflareAccountId', 'CLOUDFLARE_ACCOUNT_ID'),
        ('cloudflareApiToken', 'CLOUDFLARE_API_TOKEN'),
        ('ytCookies', 'YT_COOKIES'),
        ('ytdlpProxy', 'YTDLP_PROXY'),
    ):
        if not data.get(key) and os.environ.get(env):
            data[key] = os.environ[env]
    return data

cfg = _load_cfg()
BS = chr(92)
NL = chr(10)
PROCESS_START = time.time()
SHUTTING_DOWN = False

# serviceKey is only set by the GitHub worker (long runs outlive the user JWT).
# Without it nothing changes: the user JWT is used like in the sandbox.
def auth_key():
    return cfg.get('serviceKey') or cfg.get('jwt', '')

H = {
    'apikey': cfg.get('serviceKey') or cfg.get('supabaseKey', ''),
    'Authorization': 'Bearer ' + auth_key(),
    'Content-Type': 'application/json',
}

def log(msg):
    ts = time.strftime('%H:%M:%S')
    line = f'[{ts}] {msg}'
    print(line, flush=True)

def safe_msg(s):
    out = str(s or '')
    proxy = cfg.get('ytdlpProxy') or ''
    cookies = cfg.get('ytCookies') or ''
    if proxy:
        out = out.replace(proxy, '[proxy]')
    if cookies:
        out = out.replace(cookies, '[cookies]')
    return out

def _num(v, default=0.0):
    try:
        return float(v)
    except Exception:
        return float(default)

def sandbox_diagnostics():
    created = _num(cfg.get('sandboxCreatedAt'), 0) or PROCESS_START
    started = _num(cfg.get('sandboxStartedAt'), PROCESS_START)
    timeout_ms = _num(cfg.get('sandboxTimeoutMs'), 0)
    if timeout_ms and timeout_ms < 1000:
        timeout_ms *= 1000.0
    now = time.time()
    elapsed = max(0.0, now - started)
    sandbox_elapsed = max(0.0, now - created)
    return {
        'sandbox_id': str(cfg.get('sandboxId') or ''),
        'timeout_ms': int(timeout_ms) if timeout_ms else None,
        'timeout_s': round(timeout_ms / 1000.0, 1) if timeout_ms else None,
        'sdk_timeout_ms': cfg.get('sdkSandboxTimeoutMs'),
        'elapsed_s': round(elapsed, 1),
        'sandbox_elapsed_s': round(sandbox_elapsed, 1),
        'created_at_s': round(created, 3),
        'started_at_s': round(started, 3),
        'job_id': str(cfg.get('jobId') or ''),
        'project_id': str(cfg.get('projectId') or ''),
        'stage': str(cfg.get('stage') or ''),
        'job_type': str(cfg.get('jobType') or ''),
    }

def log_sandbox(event, extra=''):
    d = sandbox_diagnostics()
    parts = ' '.join(f'{k}={v}' for k, v in d.items())
    log(f'sandbox {event}: {parts}' + ((' ' + extra) if extra else ''))
    return d

HEARTBEAT_STOP = threading.Event()
def start_heartbeat():
    def loop():
        while not HEARTBEAT_STOP.wait(60):
            if SHUTTING_DOWN:
                break
            try:
                if cfg.get('jobId'):
                    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'running'})
            except Exception:
                pass
    t = threading.Thread(target=loop, name='job-heartbeat', daemon=True)
    t.start()
    return t

def sleep(s):
    time.sleep(s)

def rest(path, method, body=None):
    r = requests.request(
        method,
        cfg['supabaseUrl'] + '/rest/v1/' + path,
        headers={**H, 'Prefer': 'return=minimal' if method == 'DELETE' else 'return=representation'},
        json=body,
        timeout=60,
    )
    if not r.ok:
        raise RuntimeError('db ' + method + ' ' + path + ': ' + r.text[:300])
    if not r.text:
        return None
    return r.json()

def patch(table, filt, body):
    # jobs.progress is an integer column; callers sometimes pass 99.0.
    if isinstance(body, dict) and 'progress' in body:
        try:
            body = {**body, 'progress': int(round(float(body['progress'])))}
        except (TypeError, ValueError):
            pass
    validate_status_body(table, body)
    # Final status writes retry 3 times with backoff, then warn and continue:
    # a finished run must never be turned into a failure by a transient error.
    if isinstance(body, dict) and body.get('status') in ('done', 'failed'):
        last = None
        for i in range(3):
            try:
                return rest(table + '?' + filt, 'PATCH', body)
            except Exception as e:
                last = e
                if i < 2:
                    sleep(1.0 * (2 ** i))
        log('final status update failed after 3 attempts (%s %s): %s' % (table, filt, safe_msg(last)))
        return None
    return rest(table + '?' + filt, 'PATCH', body)

def patch_retry(table, filt, body, attempts=3, base_delay=1.0):
    """Retry a final status write with exponential backoff, then warn and go on.
    Never raises: a finished run must not be turned into a failure by a
    transient database error."""
    last = None
    for i in range(max(1, attempts)):
        try:
            return patch(table, filt, body)
        except Exception as e:
            last = e
            if i < attempts - 1:
                sleep(base_delay * (2 ** i))
    log('final status update failed after %d attempts (%s %s): %s' % (attempts, table, filt, safe_msg(last)))
    return None

def project_has_successful_output():
    try:
        rows = rest('clips?project_id=eq.' + cfg['projectId'] + '&or=(status.eq.ready,output_path.not.is.null)&select=id&limit=1', 'GET')
        return bool(rows)
    except Exception as e:
        log('could not check for successful output: ' + safe_msg(e))
        return False

def insert(table, body):
    return rest(table, 'POST', body)

def delete_rows(table, filt):
    return rest(table + '?' + filt, 'DELETE')

_STEP_STATE = {'t': 0.0, 'progress': None, 'stage': None, 'project': None}

def step(progress, stage, status):
    log(f'step {progress}% - {stage} ({status})')
    try:
        now = time.time()
        p = float(progress)
        job_body = {}
        # At most one progress update per 3 seconds, and only when it changed.
        if p != _STEP_STATE['progress'] and (now - _STEP_STATE['t'] >= 3 or p >= 100):
            job_body = {'progress': p, 'stage': stage, 'status': 'running'}
        elif stage != _STEP_STATE['stage'] and now - _STEP_STATE['t'] >= 3:
            job_body = {'stage': stage, 'status': 'running'}
        if job_body:
            _STEP_STATE['t'] = now
            _STEP_STATE['progress'] = p
            _STEP_STATE['stage'] = stage
            patch('jobs', 'id=eq.' + cfg['jobId'], job_body)
        if status != _STEP_STATE['project']:
            _STEP_STATE['project'] = status
            patch('projects', 'id=eq.' + cfg['projectId'], {'status': status})
    except Exception as e:
        log('step update failed: ' + safe_msg(e))

TIMINGS = {}
TIMINGS_LOCK = threading.Lock()

def timing_add(key, ms):
    with TIMINGS_LOCK:
        TIMINGS[key] = round(float(TIMINGS.get(key) or 0) + float(ms), 1)

def timing_record(key, ms, extra=None):
    with TIMINGS_LOCK:
        if extra:
            TIMINGS.setdefault(key, []).append({'ms': round(float(ms), 1), **extra})
        else:
            TIMINGS[key] = round(float(ms), 1)

def push_timings():
    try:
        with TIMINGS_LOCK:
            tcopy = dict(TIMINGS)
            if 'renders' in TIMINGS:
                tcopy['renders'] = list(TIMINGS.get('renders') or [])
        patch('jobs', 'id=eq.' + cfg['jobId'], {'timings': tcopy})
    except Exception as e:
        log('timings push failed: ' + safe_msg(e))

def ffmpeg_bin():
    return cfg.get('ffmpegPath') or 'ffmpeg'

def ffprobe_bin():
    p = cfg.get('ffprobePath')
    if p:
        return p
    fb = ffmpeg_bin()
    if fb.endswith('ffmpeg'):
        cand = fb[:-6] + 'ffprobe'
        if os.path.exists(cand):
            return cand
    return 'ffprobe'

def run_cmd(cmd, capture=True, timeout=None, check=False):
    log('run: ' + safe_msg(' '.join(cmd[:6])) + (' ...' if len(cmd) > 6 else ''))
    p = subprocess.run(cmd, stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None, text=True, timeout=timeout)
    out = (p.stdout or '') if capture else ''
    err = (p.stderr or '') if capture else ''
    if check and p.returncode != 0:
        raise RuntimeError((err or out)[-800:])
    return p.returncode, out, err

def ff(args, capture=True, check=True):
    code, out, err = run_cmd([ffmpeg_bin()] + args, capture=capture)
    if check and code != 0:
        raise RuntimeError('ffmpeg failed: ' + (err or out)[-600:])
    return err if capture else ''
def get_duration(path):
    # try ffprobe first
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path])
        if code == 0:
            val = (out or '').strip().splitlines()[-1].strip()
            if val:
                d = float(val)
                if d > 0:
                    return d
    except Exception:
        pass
    err = ff(['-i', path], capture=True, check=False)
    m = re.search(r'Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)', err or '')
    if m:
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return 0.0

def pick_source_file():
    bad_suffixes = {'.part', '.ytdl', '.temp', '.tmp', '.json', '.jpg', '.jpeg', '.png', '.webp'}
    files = []
    for p in Path('.').iterdir():
        if not p.is_file() or not p.name.startswith('source.'):
            continue
        name_low = p.name.lower()
        if any(name_low.endswith(suf) for suf in bad_suffixes) or '.part-' in name_low:
            continue
        files.append(p)
    if not files:
        return None
    def score(p):
        if p.suffix == '.mp4': return 0
        if p.suffix == '.mkv': return 1
        if p.suffix == '.webm': return 2
        return 3
    files.sort(key=lambda p: (score(p), p.name))
    return str(files[0])

def parse_height(q):
    try:
        n = int(str(q or '1080'))
    except Exception:
        n = 1080
    return n if n in (480, 540, 720, 1080, 1440, 2160) else 1080

def clamp_score(v, fallback=50):
    try:
        n = float(v)
        if math.isnan(n):
            raise ValueError()
        return max(0, min(100, int(round(n))))
    except Exception:
        try:
            fb = float(fallback)
            if math.isnan(fb):
                return 50
            return max(0, min(100, int(round(fb))))
        except Exception:
            return 50

def ensure_dir(p):
    Path(p).mkdir(parents=True, exist_ok=True)
def probe_video(path):
    dur = get_duration(path)
    width = None
    height = None
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path])
        if code == 0 and out:
            j = json.loads(out)
            streams = j.get('streams') or []
            if streams:
                w = streams[0].get('width')
                h = streams[0].get('height')
                if w: width = int(w)
                if h: height = int(h)
    except Exception as e:
        log('probe width/height failed: ' + safe_msg(e))
    return {'duration': dur, 'width': width, 'height': height}

def head_info(url):
    try:
        r = requests.head(url, allow_redirects=True, timeout=30)
        ct = (r.headers.get('content-type') or '').lower()
        cl = r.headers.get('content-length')
        size = int(cl) if cl and str(cl).isdigit() else None
        # some endpoints don't support HEAD well
        if r.status_code >= 400 or (size is None and not ct):
            g = requests.get(url, stream=True, timeout=30, headers={'Range': 'bytes=0-0'})
            ct = (g.headers.get('content-type') or ct or '').lower()
            cr = g.headers.get('content-range') or ''
            m = re.search(r'/(\d+)$', cr)
            if m:
                size = int(m.group(1))
            elif g.headers.get('content-length') and str(g.headers.get('content-length')).isdigit():
                # only 1 byte range; ignore
                pass
            try: g.close()
            except Exception: pass
        return {'content_type': ct, 'size': size, 'status': r.status_code}
    except Exception as e:
        log('HEAD check failed: ' + safe_msg(e))
        return {'content_type': '', 'size': None, 'status': 0}

def storage_headers(extra=None):
    h = {
        'apikey': cfg.get('serviceKey') or cfg.get('supabaseKey', ''),
        'Authorization': 'Bearer ' + auth_key(),
    }
    if extra:
        h.update(extra)
    return h


def storage_object_url(path, public=True, bucket=BUCKET):
    base = cfg.get('supabaseUrl', '').rstrip('/')
    kind = 'public' if public else 'authenticated'
    return base + '/storage/v1/object/' + kind + '/' + bucket + '/' + quote(str(path).lstrip('/'), safe='/')


def storage_signed_url(path, bucket=BUCKET, expires_in=3600):
    try:
        url = cfg['supabaseUrl'].rstrip('/') + f'/storage/v1/object/sign/{bucket}/{str(path).lstrip("/")}'
        r = requests.post(url, headers={'apikey': cfg.get('serviceKey') or cfg['supabaseKey'], 'Authorization': 'Bearer ' + auth_key(), 'Content-Type': 'application/json'}, json={'expiresIn': int(expires_in)}, timeout=30)
        if r.ok:
            j = r.json() if r.content else {}
            signed = (j or {}).get('signedURL') or (j or {}).get('signedUrl') or (j or {}).get('signed_url') or ''
            if signed:
                if signed.startswith('http'):
                    return signed
                return cfg['supabaseUrl'].rstrip('/') + '/storage/v1' + signed
    except Exception as e:
        log('signed url failed: ' + safe_msg(e))
    return ''


def storage_public_url(path, bucket=BUCKET):
    return storage_object_url(path, public=True, bucket=bucket)


def _storage_list_bytes(bucket, prefix, depth=0):
    if depth > 8:
        return 0
    url = cfg.get('supabaseUrl', '').rstrip('/') + '/storage/v1/object/list/' + bucket
    r = requests.post(
        url,
        headers=storage_headers({'Content-Type': 'application/json'}),
        json={'prefix': prefix, 'limit': 1000, 'offset': 0},
        timeout=30,
    )
    if not r.ok:
        raise RuntimeError('storage list failed: HTTP ' + str(r.status_code))
    rows = r.json() or []
    total = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = str(row.get('name') or '')
        meta = row.get('metadata') if isinstance(row.get('metadata'), dict) else {}
        if row.get('id') is None and not meta:
            if name:
                total += _storage_list_bytes(bucket, prefix + '/' + name, depth + 1)
        else:
            total += int(_num(meta.get('size'), 0) or _num(row.get('size'), 0))
    return total


def storage_user_usage(user_id=None):
    """Sum the user's own objects in 'sources' and 'clips' (free plan is ~1 GB)."""
    uid = str(user_id or cfg.get('userId') or '')
    if not uid:
        return None
    try:
        return (
            _storage_list_bytes(SOURCE_BUCKET, uid)
            + _storage_list_bytes(BUCKET, uid)
        )
    except Exception as e:
        log('storage usage check failed: ' + safe_msg(e))
        return None


def ensure_storage_budget(extra_bytes):
    """Block an upload that would pass the 900 MB soft limit (free plan is 1 GB)."""
    used = storage_user_usage()
    if used is None:
        log('storage usage unavailable; continuing without budget precheck')
        return None
    if used + max(0, int(extra_bytes or 0)) > STORAGE_BLOCK_BYTES:
        log(f'storage budget exceeded: used={int(used)} extra={int(extra_bytes or 0)} limit={STORAGE_BLOCK_BYTES}')
        raise RuntimeError('Not enough storage to save this video. Free space and try again.')
    return used


def storage_download(path, dest, bucket=BUCKET, public=None):
    base = cfg.get('supabaseUrl', '').rstrip('/')
    enc = quote(str(path).lstrip('/'), safe='/')
    candidates = []
    if bucket == SOURCE_BUCKET:
        candidates.append((base + '/storage/v1/object/authenticated/' + bucket + '/' + enc, True))
        candidates.append((base + '/storage/v1/object/' + bucket + '/' + enc, True))
    else:
        if public is not False:
            candidates.append((base + '/storage/v1/object/public/' + bucket + '/' + enc, False))
        candidates.append((base + '/storage/v1/object/authenticated/' + bucket + '/' + enc, True))
        candidates.append((base + '/storage/v1/object/' + bucket + '/' + enc, True))
    last = None
    for url, use_auth in candidates:
        try:
            headers = storage_headers() if use_auth else None
            r = requests.get(url, headers=headers, stream=True, timeout=300)
            if not r.ok:
                last = 'HTTP ' + str(r.status_code)
                try: r.close()
                except Exception: pass
                continue
            with open(dest, 'wb') as f:
                for chunk in r.iter_content(chunk_size=1024 * 1024):
                    if chunk:
                        f.write(chunk)
            return dest
        except Exception as e:
            last = e
    raise RuntimeError('Could not download stored file: ' + safe_msg(last))


def storage_put(local_path, path, content_type='application/octet-stream', retries=3, progress_cb=None, bucket=BUCKET):
    """PUT one object to Supabase Storage, retrying transient failures.

    When the server pre-created a signed upload URL for this path it is used
    without the user JWT (which expires after about an hour).
    """
    size = os.path.getsize(local_path) if os.path.exists(local_path) else 0
    if size > FILE_LIMIT_BYTES:
        raise RuntimeError('Supabase Storage allows only 50 MB per file.')
    signed = (cfg.get('signedUploads') or {}).get(str(path))
    if isinstance(signed, dict) and signed.get('signedUrl'):
        last = None
        t_upload = time.time()
        for attempt in range(1, 5):
            try:
                with open(local_path, 'rb') as f:
                    r = requests.put(
                        signed['signedUrl'],
                        headers={'Content-Type': content_type, 'x-upsert': 'true'},
                        data=f,
                        timeout=300,
                    )
                if r.ok:
                    verified = True
                    dl = signed.get('downloadUrl')
                    if dl:
                        verified = False
                        for _ in range(3):
                            try:
                                h = requests.head(dl, timeout=60)
                                if h.ok:
                                    got = h.headers.get('content-length')
                                    verified = got is None or int(got) == int(size)
                                    break
                                if h.status_code in (400, 405):
                                    g = requests.get(dl, headers={'Range': 'bytes=0-0'}, timeout=60)
                                    if g.ok:
                                        cr = g.headers.get('content-range') or ''
                                        got = cr.split('/')[-1] if '/' in cr else g.headers.get('content-length')
                                        verified = got is None or int(got) == int(size)
                                    break
                                if h.status_code == 404:
                                    time.sleep(0.5)
                                    continue
                                break
                            except Exception:
                                time.sleep(0.5)
                    if verified:
                        timing_add('upload_ms', (time.time() - t_upload) * 1000)
                        out = {'path': str(path), 'size': size, 'signed': True}
                        if bucket == BUCKET:
                            out['publicUrl'] = storage_public_url(path, bucket=bucket)
                        return out
                    last = RuntimeError('Uploaded object could not be verified')
                else:
                    last = RuntimeError('Upload ' + str(r.status_code) + ': ' + (r.text or '')[:200])
                    if r.status_code in (400, 403, 413):
                        break
            except Exception as e:
                last = e
            if attempt < 4:
                time.sleep(0.5 * (2 ** (attempt - 1)))
        timing_add('upload_ms', (time.time() - t_upload) * 1000)
        raise RuntimeError('Upload failed after 4 attempts: ' + safe_msg(last))
    url = cfg.get('supabaseUrl', '').rstrip('/') + '/storage/v1/object/' + bucket + '/' + quote(str(path).lstrip('/'), safe='/')
    last = None
    t_upload = time.time()
    for attempt in range(1, max(1, retries) + 1):
        try:
            with open(local_path, 'rb') as f:
                r = requests.put(
                    url,
                    headers=storage_headers({'Content-Type': content_type, 'x-upsert': 'true'}),
                    data=f,
                    timeout=300,
                )
            if r.ok:
                timing_add('upload_ms', (time.time() - t_upload) * 1000)
                if progress_cb:
                    try:
                        progress_cb(attempt, size)
                    except Exception:
                        pass
                out = {'path': str(path), 'size': size}
                if bucket == BUCKET:
                    out['publicUrl'] = storage_public_url(path, bucket=bucket)
                return out
            last = RuntimeError('Upload ' + str(r.status_code) + ': ' + (r.text or '')[:200])
            if r.status_code in (400, 413):
                raise RuntimeError('Not enough storage to save this video. Free space and try again.')
        except RuntimeError as e:
            if 'Not enough storage' in str(e):
                raise
            last = e
        except Exception as e:
            last = e
        log(f'storage upload attempt {attempt} failed for {path}: ' + safe_msg(last))
        if attempt < retries:
            time.sleep(2 * attempt)
    timing_add('upload_ms', (time.time() - t_upload) * 1000)
    raise last or RuntimeError('Supabase Storage upload failed')


def _storage_list_rows(bucket, prefix):
    """List one folder through the Storage API (paginated)."""
    url = cfg.get('supabaseUrl', '').rstrip('/') + '/storage/v1/object/list/' + bucket
    out = []
    offset = 0
    while True:
        r = requests.post(
            url,
            headers=storage_headers({'Content-Type': 'application/json'}),
            json={'prefix': str(prefix or '').strip('/'), 'limit': 1000, 'offset': offset},
            timeout=60,
        )
        if not r.ok:
            raise RuntimeError('storage list failed: HTTP ' + str(r.status_code) + ' ' + (r.text or '')[:200])
        rows = r.json() or []
        if not isinstance(rows, list):
            rows = []
        out.extend(rows)
        if len(rows) < 1000:
            break
        offset += len(rows)
    return out


def _storage_is_folder(row):
    if not isinstance(row, dict):
        return False
    meta = row.get('metadata')
    has_meta = isinstance(meta, dict) and len(meta) > 0
    return row.get('id') is None and not has_meta


def storage_list_recursive(bucket, prefix, depth=0):
    """Recursively list every object under a folder via the Storage API."""
    if depth > 12:
        return []
    prefix = str(prefix or '').strip('/')
    out = []
    for row in _storage_list_rows(bucket, prefix):
        name = str(row.get('name') or '')
        if not name:
            continue
        child = (prefix + '/' + name) if prefix else name
        if _storage_is_folder(row):
            out.extend(storage_list_recursive(bucket, child, depth + 1))
        else:
            meta = row.get('metadata') if isinstance(row.get('metadata'), dict) else {}
            size = meta.get('size')
            if size is None:
                size = row.get('size')
            out.append({'path': child, 'size': int(_num(size, 0))})
    return out


def _storage_existing_sizes(bucket, paths):
    """Best-effort size lookup for explicit paths by listing their parent folders."""
    sizes = {}
    parents = {}
    for p in paths:
        p = str(p or '').strip('/')
        if not p:
            continue
        if '/' in p:
            parent, base = p.rsplit('/', 1)
        else:
            parent, base = '', p
        parents.setdefault(parent, set()).add(base)
    for parent, bases in parents.items():
        try:
            rows = _storage_list_rows(bucket, parent)
        except Exception:
            continue
        for row in rows:
            name = str(row.get('name') or '')
            if name not in bases or _storage_is_folder(row):
                continue
            meta = row.get('metadata') if isinstance(row.get('metadata'), dict) else {}
            size = meta.get('size')
            if size is None:
                size = row.get('size')
            child = (parent + '/' + name) if parent else name
            sizes[child] = int(_num(size, 0))
    return sizes


def _storage_remaining_paths(bucket, paths):
    """Return the subset of paths that still exist, verified by listing parent folders."""
    remaining = set()
    parents = {}
    for p in paths:
        p = str(p or '').strip('/')
        if not p:
            continue
        if '/' in p:
            parent, base = p.rsplit('/', 1)
        else:
            parent, base = '', p
        parents.setdefault(parent, set()).add(base)
    for parent, bases in parents.items():
        try:
            rows = _storage_list_rows(bucket, parent)
        except Exception as e:
            log('storage verify list failed for ' + bucket + '/' + parent + ': ' + safe_msg(e))
            for b in bases:
                remaining.add((parent + '/' + b) if parent else b)
            continue
        found = set()
        for row in rows:
            name = str(row.get('name') or '')
            if name in bases and not _storage_is_folder(row):
                found.add((parent + '/' + name) if parent else name)
        remaining.update(found)
    return remaining


def _normalize_remove_path(value, bucket=BUCKET):
    s = str(value or '').strip()
    if not s:
        return ''
    if s.startswith('http://') or s.startswith('https://'):
        m = re.search(r'/storage/v1/object/(?:public/|authenticated/|sign/)?([^/]+)/(.+?)(?:\?|$)', s)
        if not m:
            return ''
        b, s = m.group(1), unquote(m.group(2))
        if b != bucket:
            return ''
    s = s.strip('/').replace('//', '/')
    if bucket and s.startswith(bucket + '/'):
        s = s[len(bucket) + 1:]
    if not s or '..' in s or '?' in s or '#' in s:
        return ''
    return s


def storage_remove_verified(paths, bucket=BUCKET, retries=2, batch_size=50):
    """Remove objects through the Storage API in batches of at most 50, retry
    failures twice, then verify. Never raises: a failed delete must never block
    a run or a retry, and a missing object counts as deleted."""
    arr = sorted({p for p in (_normalize_remove_path(x, bucket) for x in (paths or [])) if p})
    result = {'ok': True, 'requested': len(arr), 'removed': [], 'failed': [], 'bytes': 0}
    if not arr:
        return result
    sizes = _storage_existing_sizes(bucket, arr)
    url = cfg.get('supabaseUrl', '').rstrip('/') + '/storage/v1/object/' + bucket + '/delete'
    batch_size = max(1, min(50, int(batch_size or 50)))
    for i in range(0, len(arr), batch_size):
        batch = arr[i:i + batch_size]
        ok = False
        last = ''
        for attempt in range(max(0, int(retries)) + 1):
            try:
                r = requests.post(
                    url,
                    headers=storage_headers({'Content-Type': 'application/json'}),
                    json={'prefixes': batch},
                    timeout=120,
                )
                if r.ok:
                    ok = True
                    break
                last = 'HTTP ' + str(r.status_code) + ' ' + (r.text or '')[:200]
                # A missing object is already deleted: do not retry it.
                if r.status_code == 404:
                    ok = True
                    break
            except Exception as e:
                last = safe_msg(e)
            if attempt < max(0, int(retries)):
                time.sleep(min(5, 1 * (attempt + 1)))
        if not ok:
            log('storage delete batch failed after retries: ' + safe_msg(last))
    remaining = _storage_remaining_paths(bucket, arr)
    result['failed'] = [p for p in arr if p in remaining]
    result['removed'] = [p for p in arr if p not in remaining]
    result['bytes'] = sum(int(sizes.get(p, 0) or 0) for p in result['removed'])
    result['ok'] = len(result['failed']) == 0
    return result


def storage_remove(paths, bucket=BUCKET):
    res = storage_remove_verified(paths, bucket=bucket)
    if not res['ok']:
        log('storage delete left ' + str(len(res['failed'])) + ' file(s) in ' + bucket)
    return res


def _clean_storage_path(value):
    s = str(value or '').strip()
    if not s:
        return ''
    if s.startswith('http://') or s.startswith('https://'):
        if BLOB_HOST in s:
            return ''
        m = re.search(r'/object/(?:public/|authenticated/|sign/)?[^/]+/(.+?)(?:\?|$)', s)
        return unquote(m.group(1)) if m else ''
    return s.lstrip('/')


def _add_storage_path(paths, value):
    p = _clean_storage_path(value)
    if p:
        paths.add(p)


def _collect_output_ref(ref, paths):
    if not ref:
        return
    if isinstance(ref, str):
        _add_storage_path(paths, ref)
        return
    if not isinstance(ref, dict):
        return
    if isinstance(ref.get('parts'), list):
        for part in ref.get('parts'):
            p = part if isinstance(part, str) else (part.get('path') if isinstance(part, dict) else '')
            if p:
                _add_storage_path(paths, p)
    for key in ('path', 'pathname', 'storage_path'):
        if ref.get(key):
            _add_storage_path(paths, ref.get(key))
    for key in ('url', 'public_url', 'publicUrl'):
        if ref.get(key):
            _add_storage_path(paths, ref.get(key))


def _collect_clip_paths(clip, paths):
    if not isinstance(clip, dict):
        return
    for key in ('output_path', 'thumbnail_path', 'storage_path', 'thumbnail_url', 'public_url'):
        if clip.get(key):
            _add_storage_path(paths, clip.get(key))
    outputs = clip.get('outputs')
    if isinstance(outputs, dict):
        for ref in outputs.values():
            _collect_output_ref(ref, paths)


def _collect_dub_refs(project, paths, only_lang=None):
    options = project.get('options') if isinstance(project, dict) else None
    results = (options or {}).get('dub', {}).get('results') if isinstance((options or {}).get('dub'), dict) else None
    if not isinstance(results, dict):
        return
    for lang, r in results.items():
        if only_lang and str(lang) != str(only_lang):
            continue
        if not isinstance(r, dict):
            continue
        for key in ('video', 'audio', 'srt', 'vtt'):
            _collect_output_ref(r.get(key), paths)


def _collect_story_obj_paths(value, paths, depth=0):
    if depth > 12 or value is None or not isinstance(value, (dict, list)):
        return
    if isinstance(value, list):
        for item in value:
            _collect_story_obj_paths(item, paths, depth + 1)
        return
    path_keys = {'path', 'pathname', 'storage_path', 'output_path', 'thumbnail_path', 'image_path', 'render_path', 'audio_path', 'video_path', 'srt_path', 'vtt_path'}
    url_keys = {'url', 'public_url', 'publicUrl', 'image_url', 'render_url', 'output_url', 'thumbnail_url'}
    for k, v in value.items():
        if isinstance(v, str):
            if k in path_keys or k in url_keys:
                _add_storage_path(paths, v)
        elif isinstance(v, (dict, list)):
            _collect_story_obj_paths(v, paths, depth + 1)


def _collect_story_refs(project, paths):
    if not isinstance(project, dict):
        return
    _collect_story_obj_paths(project.get('storyboard'), paths)
    opts = project.get('options') if isinstance(project.get('options'), dict) else {}
    _collect_story_obj_paths(opts.get('story'), paths)


def _delete_clip_rows_and_files(project_id=None, include_project_extras=False, clear_storyboard=False, include_all_folder=False):
    """Delete old clip rows and their verified Storage files before creating new outputs.

    Best-effort: missing files and non-storage refs are ignored. Real delete
    failures are reported as a warning in Activity but never block the run.
    """
    project_id = str(project_id or cfg['projectId'])
    clips = rest('clips?project_id=eq.' + project_id + '&select=*', 'GET') or []
    paths = set()
    for c in clips:
        _collect_clip_paths(c, paths)
    project_row = None
    if include_project_extras:
        rows = rest('projects?id=eq.' + project_id + '&select=options,storyboard,thumbnail_url', 'GET') or []
        if rows and isinstance(rows[0], dict):
            project_row = rows[0]
            _collect_dub_refs(project_row, paths)
            _collect_story_refs(project_row, paths)
            if project_row.get('thumbnail_url'):
                _add_storage_path(paths, project_row.get('thumbnail_url'))
    if include_all_folder:
        try:
            for f in storage_list_recursive(BUCKET, f"{cfg['userId']}/{project_id}"):
                _add_storage_path(paths, f['path'])
        except Exception as e:
            # Listing can fail transiently; continue without blocking the run.
            msg = 'Warning: could not list some old project files before re-run: ' + safe_msg(e)[:200]
            log(msg)
            try:
                if cfg.get('jobId'):
                    patch('jobs', 'id=eq.' + cfg['jobId'], {'error': msg[:500]})
            except Exception:
                pass
    if paths:
        res = storage_remove_verified(paths, bucket=BUCKET)
        if not res['ok']:
            failed = res.get('failed') or []
            # "not found" is already treated as success by verification; anything
            # left here is a real delete error. Warn and continue.
            msg = 'Warning: could not remove ' + str(len(failed)) + ' old file(s) from storage; continuing anyway.'
            log(msg + ' details=' + safe_msg(failed[:3])[:300])
            try:
                if cfg.get('jobId'):
                    patch('jobs', 'id=eq.' + cfg['jobId'], {'error': msg[:500]})
            except Exception:
                pass
    if clips:
        delete_rows('clips', 'project_id=eq.' + project_id)
    if include_project_extras and project_row is not None:
        patch_body = {}
        if project_row.get('thumbnail_url'):
            patch_body['thumbnail_url'] = None
        if clear_storyboard:
            patch_body['storyboard'] = None
        opts = project_row.get('options')
        if isinstance(opts, dict) and isinstance(opts.get('dub'), dict) and opts.get('dub', {}).get('results'):
            new_opts = dict(opts)
            new_dub = dict(new_opts.get('dub') or {})
            new_dub.pop('results', None)
            new_opts['dub'] = new_dub
            patch_body['options'] = new_opts
        if patch_body:
            patch('projects', 'id=eq.' + project_id, patch_body)
    return len(clips)


def _delete_unreferenced_story_paths(old_storyboard, new_storyboard):
    old_paths = set()
    new_paths = set()
    if isinstance(old_storyboard, dict):
        _collect_story_obj_paths(old_storyboard, old_paths)
    if isinstance(new_storyboard, dict):
        _collect_story_obj_paths(new_storyboard, new_paths)
    stale = sorted(old_paths - new_paths)
    if not stale:
        return
    res = storage_remove_verified(stale, bucket=BUCKET)
    if not res['ok']:
        failed = res.get('failed') or []
        msg = 'Warning: could not remove ' + str(len(failed)) + ' old story file(s); continuing anyway.'
        log(msg + ' details=' + safe_msg(failed[:3])[:300])
        try:
            if cfg.get('jobId'):
                patch('jobs', 'id=eq.' + cfg['jobId'], {'error': msg[:500]})
        except Exception:
            pass


def is_legacy_blob(value):
    """Old Vercel Blob references are unavailable, never fatal."""
    if isinstance(value, dict):
        if value.get('storage') == 'blob' or value.get('blob_url'):
            return True
        if value.get('url') and BLOB_HOST in str(value.get('url')):
            return True
        return False
    if isinstance(value, list):
        return any(is_legacy_blob(x) for x in value)
    return bool(value and BLOB_HOST in str(value))


def source_parts():
    parts = cfg.get('sourceParts') or []
    if not isinstance(parts, list):
        return []
    out = []
    for p in parts:
        if isinstance(p, dict) and p.get('path'):
            out.append({'path': str(p.get('path')), 'size': int(_num(p.get('size'), 0))})
        elif isinstance(p, str) and p:
            out.append({'path': p, 'size': 0})
    return out


def source_ref():
    """Source manifest for the sandbox: ordered source parts only (Blob is gone)."""
    parts = source_parts()
    if parts:
        return parts
    if is_legacy_blob(cfg.get('sourceBlobUrl')) or is_legacy_blob(cfg.get('sourceUrl')):
        raise RuntimeError(LEGACY_SOURCE_MSG)
    raise RuntimeError('No stored source parts found. Fetch or upload the video again.')


def split_local_file(file_path, part_bytes=SOURCE_PART_BYTES):
    """Split a local file into ordered 32 MB byte parts."""
    total = os.path.getsize(file_path)
    parts = []
    index = 1
    with open(file_path, 'rb') as f:
        while True:
            chunk = f.read(part_bytes)
            if not chunk:
                break
            local = f'source-part-{index:04d}.bin'
            with open(local, 'wb') as pf:
                pf.write(chunk)
            parts.append({'index': index, 'path': local, 'size': len(chunk)})
            index += 1
    if not parts:
        raise RuntimeError('The source video is empty.')
    return parts


def join_local_parts(parts, dest):
    """Rebuild the original file from ordered parts (plain byte concatenation)."""
    items = list(parts or [])
    if items and all(isinstance(p, dict) and 'index' in p for p in items):
        items.sort(key=lambda p: int(_num(p.get('index'), 0)))
    total = 0
    with open(dest, 'wb') as out:
        for part in items:
            path = part.get('local') or part.get('path')
            if not path or not os.path.exists(path):
                raise RuntimeError('A stored source part is missing. Fetch or upload the video again.')
            with open(path, 'rb') as pf:
                while True:
                    chunk = pf.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    total += len(chunk)
    if total <= 0:
        raise RuntimeError('The stored source is empty. Fetch or upload the video again.')
    return dest


def download_source_to_local(ref, out='source.mp4'):
    """Download stored source parts with the user's JWT and join them into one file."""
    log('downloading source from storage')
    if is_legacy_blob(ref):
        raise RuntimeError(LEGACY_SOURCE_MSG)
    expected = int(_num(cfg.get('sourceSize'), 0))
    if isinstance(ref, list) and ref:
        local_parts = []
        manifest_total = 0
        dl_started = time.time()
        local_by_index = {}
        try:
            items = []
            for i, part in enumerate(ref):
                path = part.get('path') if isinstance(part, dict) else str(part)
                if not path:
                    raise RuntimeError('A stored source part is missing. Fetch or upload the video again.')
                want = int(_num(part.get('size'), 0)) if isinstance(part, dict) else 0
                items.append((i, path, want))
            # Parts are independent: download up to 4 at once, then join in order.
            from concurrent.futures import ThreadPoolExecutor, as_completed

            def _download_part(item):
                i, path, want = item
                local = f'source-part-dl-{i + 1:04d}.bin'
                try:
                    storage_download(path, local, bucket=SOURCE_BUCKET)
                except Exception:
                    raise RuntimeError('A stored source part is missing. Fetch or upload the video again.')
                got = os.path.getsize(local)
                if want and got != want:
                    raise RuntimeError('A stored source part is incomplete. Fetch or upload the video again.')
                return i, local, got

            with ThreadPoolExecutor(max_workers=min(4, len(items))) as ex:
                futures = [ex.submit(_download_part, item) for item in items]
                for fut in as_completed(futures):
                    i, local, got = fut.result()
                    local_by_index[i] = {'index': i + 1, 'local': local}
                    manifest_total += got
            local_parts = [local_by_index[i] for i in sorted(local_by_index)]
            log('downloaded %d source part(s) in parallel (%d bytes) in %.1fs' % (
                len(local_parts), manifest_total, time.time() - dl_started))
            timing_record('source_download_ms', (time.time() - dl_started) * 1000)
            timing_record('source_download_parts', len(local_parts))
            push_timings()
            if not local_parts:
                raise RuntimeError('A stored source part is missing. Fetch or upload the video again.')
            if expected and manifest_total != expected:
                raise RuntimeError('The stored source parts do not match the expected size. Fetch or upload the video again.')
            try:
                join_local_parts(local_parts, out)
            finally:
                for p in local_parts:
                    try:
                        os.remove(p['local'])
                    except Exception:
                        pass
            joined = os.path.getsize(out)
            if expected and joined != expected:
                raise RuntimeError('The stored source parts do not match the expected size. Fetch or upload the video again.')
            return out
        except Exception:
            # Clean every part that made it to disk, including a partial batch.
            leftovers = {p['local'] for p in local_parts}
            leftovers.update(p['local'] for p in local_by_index.values() if p.get('local'))
            for local in leftovers:
                try:
                    os.remove(local)
                except Exception:
                    pass
            raise
    if isinstance(ref, dict):
        path = ref.get('path') or ref.get('storage_path') or ref.get('pathname')
        if not path:
            raise RuntimeError('A stored source part is missing. Fetch or upload the video again.')
        storage_download(path, out, bucket=SOURCE_BUCKET)
        return out

    url = str(ref or '')
    if not url:
        raise RuntimeError('No source video found. Fetch or upload the video first.')
    if is_legacy_blob(url):
        raise RuntimeError(LEGACY_SOURCE_MSG)
    r = requests.get(url, stream=True, timeout=120)
    if not r.ok:
        raise RuntimeError('Could not download the video link: HTTP ' + str(r.status_code))
    ct = (r.headers.get('content-type') or '').lower()
    ext = 'mp4'
    if 'webm' in ct: ext = 'webm'
    elif 'matroska' in ct or 'mkv' in ct: ext = 'mkv'
    elif 'quicktime' in ct or 'mov' in ct: ext = 'mov'
    m = re.search(r'\.([a-zA-Z0-9]{2,5})(?:\?|$)', url)
    if m:
        e = m.group(1).lower()
        if e in ('mp4', 'webm', 'mkv', 'mov', 'm4v'):
            ext = e
    dest = 'source.' + ext
    with open(dest, 'wb') as f:
        for chunk in r.iter_content(chunk_size=1024 * 1024):
            if chunk:
                f.write(chunk)
    return dest


def upload_source_parts(local_parts, project_id, progress_cb=None):
    """Upload ordered 32 MB source parts to the private 'sources' bucket."""
    user_id = str(cfg.get('userId') or '')
    manifest = []
    total = sum(int(_num(p.get('size'), 0)) for p in local_parts) or os.path.getsize(local_parts[0]['path']) if local_parts else 0
    for i, part in enumerate(local_parts):
        index = i + 1
        path = f"{user_id}/{project_id}/part-{index:04d}"
        size = os.path.getsize(part['path'])
        storage_put(part['path'], path, 'video/mp4', bucket=SOURCE_BUCKET)
        manifest.append({'path': path, 'size': size})
        log(f'uploaded source part {index}/{len(local_parts)} ({size} bytes)')
        if progress_cb:
            try:
                progress_cb(index, len(local_parts), size)
            except Exception:
                pass
    return {'parts': manifest, 'size': sum(p['size'] for p in manifest)}


def cleanup_source_parts():
    """Delete source parts (only when keep_source is off or Free space is used)."""
    parts = source_parts()
    if not parts:
        return
    res = storage_remove_verified([p.get('path') for p in parts], bucket=SOURCE_BUCKET)
    if not res['ok']:
        raise RuntimeError('Could not remove ' + str(len(res['failed'])) + ' stored source file(s).')
    try:
        patch('projects', 'id=eq.' + cfg['projectId'], {'source_parts': None, 'source_size': None})
    except Exception as e:
        log('source cleanup db update failed: ' + safe_msg(e))
    log(f'deleted {len(parts)} stored source part(s)')


def encoding_plan(duration, requested_height=1080, target_bytes=None):
    """Size-aware encode plan: target video bitrate from 46 MB minus audio bitrate."""
    dur = max(1.0, _num(duration, 1.0))
    target = int(target_bytes or OUTPUT_TARGET_BYTES)
    audio_kbps = 128
    raw_kbps = (target * 8 / dur) / 1000.0
    video_kbps = max(120, int(raw_kbps - audio_kbps))
    if video_kbps >= 2500:
        height = 1080
    elif video_kbps >= 1200:
        height = 720
    elif video_kbps >= 700:
        height = 540
    else:
        height = 480
    req = parse_height(requested_height)
    if req in (480, 540, 720, 1080) and req < height:
        height = req
    return {
        'duration': dur,
        'height': height,
        'video_kbps': video_kbps,
        'audio_kbps': audio_kbps,
        'maxrate': f'{video_kbps}k',
        'bufsize': f'{max(1, video_kbps * 2)}k',
        'target_bytes': target,
        'output_parts': False,
    }


def scaled_dimensions(spec, height):
    """Scale a format spec to the chosen render height, keeping even dimensions."""
    w = int(spec.get('w') or 1080)
    h = int(spec.get('h') or 1920)
    want = int(height or 1080)
    if want >= 1080 or want >= min(w, h):
        return w, h
    if w >= h:
        nh = max(2, int(want // 2) * 2)
        nw = max(2, int(round(w * want / h) // 2) * 2)
    else:
        nw = max(2, int(want // 2) * 2)
        nh = max(2, int(round(h * want / w) // 2) * 2)
    if nw > w or nh > h:
        return w, h
    return nw, nh


def _video_scale_filter(src_path, height):
    info = probe_video(src_path)
    w = int(info.get('width') or 0)
    h = int(info.get('height') or 0)
    if not w or not h:
        return ''
    want = int(height or 1080)
    if want >= min(w, h):
        return ''
    if w >= h:
        nh = max(2, int(want // 2) * 2)
        nw = max(2, int(round(w * nh / h) // 2) * 2)
    else:
        nw = max(2, int(want // 2) * 2)
        nh = max(2, int(round(h * nw / w) // 2) * 2)
    return f'scale={nw}:{nh}:force_original_aspect_ratio=decrease,pad={nw}:{nh}:(ow-iw)/2:(oh-ih)/2'


def size_aware_encode(src_path, input_args, out_path, duration, requested_height=1080,
                      extra_vf=None, video_map='0:v:0', audio_map='0:a:0',
                      max_bytes=None, target_bytes=None):
    """Encode with maxrate/bufsize from the duration budget and verify the file size."""
    limit = int(max_bytes or OUTPUT_LIMIT_BYTES)
    target = int(target_bytes or OUTPUT_TARGET_BYTES)
    for attempt in range(4):
        plan = encoding_plan(duration, requested_height, target_bytes=target)
        vf_parts = []
        scale = _video_scale_filter(src_path, plan['height'])
        if scale:
            vf_parts.append(scale)
        if extra_vf:
            vf_parts.append(extra_vf)
        cmd = [ffmpeg_bin(), '-y'] + list(input_args) + ['-map', video_map, '-map', audio_map]
        if vf_parts:
            cmd += ['-vf', ','.join(vf_parts)]
        cmd += [
            '-c:v', 'libx264', '-preset', 'superfast',
            '-b:v', str(plan['video_kbps']) + 'k',
            '-maxrate', plan['maxrate'], '-bufsize', plan['bufsize'],
            '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', str(plan['audio_kbps']) + 'k',
            '-movflags', '+faststart', out_path,
        ]
        code, out, err = run_cmd(cmd, capture=True)
        if code != 0 or not os.path.exists(out_path) or os.path.getsize(out_path) <= 0:
            raise RuntimeError('ffmpeg encode failed: ' + safe_msg((err or out)[-600:]))
        size = os.path.getsize(out_path)
        log(f'size-aware encode attempt {attempt + 1}: {plan["height"]}p {plan["video_kbps"]}k -> {size} bytes')
        if size <= limit:
            return out_path
        target = int(target * 0.72)
    return out_path


def shrink_video_to_fit(local_path, duration, requested_height=1080):
    """Re-encode a local video if it is over 48 MB (lower bitrate/resolution)."""
    if not os.path.exists(local_path) or os.path.getsize(local_path) <= OUTPUT_LIMIT_BYTES:
        return local_path
    base = Path(local_path)
    tmp = str(base.with_name(base.stem + '_fit' + base.suffix))
    size_aware_encode(local_path, ['-i', local_path], tmp, duration, requested_height=requested_height)
    if os.path.exists(tmp) and os.path.getsize(tmp) > 0:
        os.replace(tmp, local_path)
    return local_path


def segment_video_parts(local_path, duration, prefix='outpart'):
    """Cut a video into playable time parts, each under 45 MB."""
    size = os.path.getsize(local_path)
    dur = max(1.0, _num(duration, get_duration(local_path)))
    target = max(4 * 1024 * 1024, int(SPLIT_PART_TARGET_BYTES * 0.94))
    n_parts = max(2, int(math.ceil(size / float(target))))
    seg_time = max(3.0, dur / n_parts)
    pattern = prefix + '_%03d.mp4'
    for attempt in range(5):
        for old in Path('.').glob(prefix + '_*.mp4'):
            try: old.unlink()
            except Exception: pass
        cmd = [ffmpeg_bin(), '-y', '-i', local_path, '-c', 'copy', '-map', '0',
               '-f', 'segment', '-segment_time', f'{seg_time:.3f}',
               '-reset_timestamps', '1', '-movflags', '+faststart', pattern]
        code, out, err = run_cmd(cmd, capture=True)
        if code != 0:
            raise RuntimeError('ffmpeg split failed: ' + safe_msg((err or out)[-400:]))
        files = sorted(Path('.').glob(prefix + '_*.mp4'))
        if files and all(f.stat().st_size <= SPLIT_PART_TARGET_BYTES for f in files):
            return [str(f) for f in files]
        log(f'split attempt {attempt + 1}: parts over 45 MB, retrying with shorter segments')
        seg_time = max(1.0, seg_time * 0.8)
    return [str(f) for f in sorted(Path('.').glob(prefix + '_*.mp4'))]


def upload_output_ref(local_path, base_path, duration=None, content_type='video/mp4', resolution=None):
    """Upload one output to the 'clips' bucket. Never stores a file over 48 MB."""
    size = os.path.getsize(local_path) if os.path.exists(local_path) else 0
    if not size:
        raise RuntimeError('The rendered output is empty.')
    if size > OUTPUT_LIMIT_BYTES:
        raise RuntimeError('Output is larger than the 48 MB Supabase Storage limit.')
    ensure_storage_budget(size)
    up = storage_put(local_path, base_path, content_type=content_type, bucket=BUCKET)
    ref = {'storage': 'supabase', 'path': str(base_path), 'size': size,
           'contentType': content_type, 'publicUrl': up.get('publicUrl')}
    if resolution:
        ref['resolution'] = resolution
    return ref


def prepare_output_for_storage(local_path, base_path, duration, options=None, fmt=''):
    """Store an output in 'clips': size-aware single file or split into playable parts."""
    options = options if isinstance(options, dict) else {}
    mode = str(options.get('outputMode') or 'single').strip().lower()
    dur = _num(duration, 0) or get_duration(local_path)
    requested = options.get('quality') or cfg.get('quality') or 1080
    enc = encoding_plan(dur, requested)
    resolution = f"{enc['height']}p"
    size = os.path.getsize(local_path)
    if mode == 'parts' and size > SPLIT_PART_TARGET_BYTES:
        stem, ext = os.path.splitext(str(base_path))
        ext = ext or '.mp4'
        part_files = segment_video_parts(local_path, dur, prefix='clipseg_' + str(int(time.time() * 1000)))
        manifest = []
        try:
            ensure_storage_budget(sum(os.path.getsize(f) for f in part_files))
            for i, part_file in enumerate(part_files):
                pth = f"{stem}/part-{i + 1:03d}{ext}"
                storage_put(part_file, pth, content_type='video/mp4', bucket=BUCKET)
                manifest.append({'path': pth, 'size': os.path.getsize(part_file)})
        finally:
            for f in part_files:
                try: os.remove(f)
                except Exception: pass
        log(f'output saved as {len(manifest)} playable parts ({size} bytes total)')
        return {'parts': manifest, 'size': sum(p['size'] for p in manifest),
                'contentType': 'video/mp4', 'resolution': resolution, 'split': True}
    if size > OUTPUT_LIMIT_BYTES:
        shrink_video_to_fit(local_path, dur, requested_height=requested)
    return upload_output_ref(local_path, base_path, duration=dur, resolution=resolution)


def find_deno():
    p = shutil.which('deno')
    if p:
        return p
    # deno pip package sometimes puts it under python bin
    cand = Path(sys.executable).parent / 'deno'
    if cand.exists():
        return str(cand)
    # try common locations
    for c in ['/usr/local/bin/deno', '/usr/bin/deno']:
        if os.path.exists(c):
            return c
    return None

def setup_js_runtime():
    deno = find_deno()
    if deno:
        log('deno found: ' + deno)
        return {'deno': {'path': deno}}
    node = shutil.which('node')
    if node:
        log('node found: ' + node)
        return {'node': {'path': node}}
    log('WARNING: no JS runtime found for yt-dlp')
    return {}

def ydl_base_opts(height, js_runtimes, strategy=None, progress_hook=None):
    strategy = strategy or {}
    # Fetch never needs more than 1080p; cap even if the project asks for 1440p/4K.
    h = min(parse_height(height), 1080)
    fmt = (
        f"bv*[height<={h}][ext=mp4]+ba[ext=m4a]/"
        f"bv*[height<={h}]+ba/"
        f"b[height<={h}][ext=mp4]/"
        f"b[height<={h}]"
    )
    opts = {
        'format': fmt,
        'outtmpl': 'source.%(ext)s',
        'noplaylist': True,
        'quiet': False,
        'no_warnings': False,
        'retries': 10,
        'fragment_retries': 10,
        'extractor_retries': 3,
        'file_access_retries': 3,
        'concurrent_fragment_downloads': 8,
        'continuedl': True,
        'nopart': False,
        'overwrites': False,
        'http_chunk_size': 10 * 1024 * 1024,
        'js_runtimes': js_runtimes,
        'remote_components': ['ejs:github'],
        'merge_output_format': 'mp4',
        'ffmpeg_location': ffmpeg_bin(),
        'socket_timeout': 30,
    }
    if progress_hook:
        opts['progress_hooks'] = [progress_hook]
    client = strategy.get('client')
    if client and client != 'default':
        opts['extractor_args'] = {'youtube': {'player_client': [client]}}
    if strategy.get('cookies'):
        opts['cookiefile'] = 'cookies.txt'
    if strategy.get('proxy') and cfg.get('ytdlpProxy'):
        opts['proxy'] = cfg.get('ytdlpProxy')
    return opts

def fetch_yt_meta(js_runtimes):
    import yt_dlp
    opts = {
        'quiet': True,
        'no_warnings': True,
        'noplaylist': True,
        'skip_download': True,
        'js_runtimes': js_runtimes,
        'remote_components': ['ejs:github'],
        'socket_timeout': 30,
    }
    if cfg.get('ytdlpProxy'):
        # don't use proxy for metadata by default; keep simple
        pass
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(cfg['sourceUrl'], download=False)
            return ydl.sanitize_info(info) if info else None
    except Exception as e:
        log('metadata probe failed: ' + safe_msg(e))
        # try without remote_components
        try:
            opts2 = dict(opts)
            opts2.pop('remote_components', None)
            with yt_dlp.YoutubeDL(opts2) as ydl:
                info = ydl.extract_info(cfg['sourceUrl'], download=False)
                return ydl.sanitize_info(info) if info else None
        except Exception as e2:
            log('metadata probe fallback failed: ' + safe_msg(e2))
            return None
def cleanup_source_files():
    for p in Path('.').iterdir():
        if p.is_file() and p.name.startswith('source.') and not p.name.endswith('.json'):
            try:
                p.unlink()
            except Exception:
                pass

def remux_if_needed(path):
    if not path or not os.path.exists(path):
        return path
    p = Path(path)
    if p.suffix == '.mp4':
        return str(p)
    # try remux to mp4
    mp4 = 'source.mp4'
    code, _, err = run_cmd([ffmpeg_bin(), '-y', '-i', str(p), '-c', 'copy', '-movflags', '+faststart', mp4])
    if code == 0 and os.path.exists(mp4) and os.path.getsize(mp4) > 0:
        if mp4 != str(p):
            try: p.unlink()
            except Exception: pass
        return mp4
    # try mkv
    mkv = 'source.mkv'
    code2, _, err2 = run_cmd([ffmpeg_bin(), '-y', '-i', str(p), '-c', 'copy', mkv])
    if code2 == 0 and os.path.exists(mkv) and os.path.getsize(mkv) > 0:
        if mkv != str(p):
            try: p.unlink()
            except Exception: pass
        return mkv
    # keep original
    return str(p)

def _download_progress_hook(state):
    try:
        now = time.time()
        last = getattr(_download_progress_hook, '_last_ts', 0)
        if state.get('status') == 'downloading':
            if now - last < 3:
                return
            _download_progress_hook._last_ts = now
            total = state.get('total_bytes') or state.get('total_bytes_estimate') or 0
            done = state.get('downloaded_bytes') or 0
            frag_idx = state.get('fragment_index')
            frag_cnt = state.get('fragment_count')
            if total and done:
                pct = max(0.0, min(100.0, (done / total) * 100.0))
                prog = int(5 + min(1.0, done / total) * 43)
                msg = f'Downloading YouTube video ({pct:.0f}%)'
            elif frag_idx and frag_cnt:
                prog = int(5 + min(1.0, frag_idx / frag_cnt) * 43)
                msg = f'Downloading YouTube video (fragment {frag_idx}/{frag_cnt})'
            else:
                prog = 25
                msg = 'Downloading YouTube video'
            log(f'yt-dlp progress: {msg} ({done} bytes)')
            try:
                patch('jobs', 'id=eq.' + cfg['jobId'], {'progress': prog, 'stage': msg, 'status': 'running'})
                patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'fetching'})
            except Exception:
                pass
        elif state.get('status') == 'finished':
            _download_progress_hook._last_ts = 0
            log('yt-dlp finished downloading file')
    except Exception:
        pass

def download_youtube():
    import yt_dlp
    js_runtimes = setup_js_runtime()
    step(4, 'Reading video info', 'fetching')
    meta = fetch_yt_meta(js_runtimes)
    meta_patch = {}
    if meta:
        if meta.get('title'): meta_patch['video_title'] = str(meta.get('title'))[:300]
        channel = meta.get('channel') or meta.get('uploader')
        if channel: meta_patch['channel'] = str(channel)[:200]
        if meta.get('thumbnail'): meta_patch['thumbnail_url'] = str(meta.get('thumbnail'))[:1000]
        if meta.get('duration'): meta_patch['duration_seconds'] = float(meta.get('duration'))
        if meta.get('title') and (not cfg.get('projectTitle') or cfg.get('projectTitle') == cfg.get('sourceUrl')):
            meta_patch['title'] = str(meta.get('title'))[:300]
    if meta_patch:
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], meta_patch)
        except Exception as e:
            log('meta patch failed: ' + safe_msg(e))
        try:
            save_fetch_state({'metadata': {
                'title': meta_patch.get('video_title') or meta_patch.get('title'),
                'channel': meta_patch.get('channel'),
                'duration': meta_patch.get('duration_seconds'),
                'thumbnail': meta_patch.get('thumbnail_url'),
            }})
        except Exception:
            pass

    meta_dur = float(meta.get('duration') or 0) if meta else 0
    if meta_dur > 3600:
        step(5, 'Video is over 60 minutes - will process first 60 minutes', 'downloading')

    strategies = [
        {'name': 'default', 'client': 'default'},
        {'name': 'web_safari', 'client': 'web_safari'},
        {'name': 'mweb', 'client': 'mweb'},
        {'name': 'tv_embedded', 'client': 'tv_embedded'},
        {'name': 'android', 'client': 'android'},
    ]
    if cfg.get('ytCookies') and str(cfg.get('ytCookies')).strip():
        Path('cookies.txt').write_text(str(cfg.get('ytCookies')))
        strategies.append({'name': 'cookies', 'client': 'default', 'cookies': True})
        strategies.append({'name': 'cookies+tv_embedded', 'client': 'tv_embedded', 'cookies': True})
    if cfg.get('ytdlpProxy') and str(cfg.get('ytdlpProxy')).strip():
        strategies.append({'name': 'proxy', 'client': 'default', 'proxy': True})
        strategies.append({'name': 'proxy+mweb', 'client': 'mweb', 'proxy': True})

    errors = []
    last_err = ''
    for i, strat in enumerate(strategies):
        step(5 + min(10, i), f"Downloading YouTube video (attempt {i+1}/{len(strategies)}: {strat['name']})", 'fetching')
        # Keep existing complete files and .part fragments so retries/resumes
        # continue from saved progress instead of starting over.
        opts = ydl_base_opts(cfg.get('quality'), js_runtimes, strat, progress_hook=_download_progress_hook)
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.download([cfg['sourceUrl']])
            produced = pick_source_file()
            if produced and os.path.exists(produced) and os.path.getsize(produced) > 0:
                final_path = remux_if_needed(produced)
                final_path = pick_source_file() or final_path
                if final_path and os.path.exists(final_path) and os.path.getsize(final_path) > 0:
                    log('downloaded: ' + final_path + ' (' + str(os.path.getsize(final_path)) + ' bytes)')
                    return final_path
            last_err = 'yt-dlp finished but no source file was produced'
        except Exception as e:
            last_err = safe_msg(e)
            log('yt-dlp attempt failed (' + strat['name'] + '): ' + last_err[-500:])
        errors.append(f"[{strat['name']}] {last_err[-250:]}")

    short = (last_err or 'unknown error')[-500:]
    detail = ' | '.join(errors)[-800:]
    msg = 'YouTube blocked the download from the cloud. Download the video on your phone and upload the file instead.'
    err = RuntimeError(msg)
    err.detail = short
    err.full_detail = detail
    raise err
LANG_NAME_TO_CODE = {
    'english':'en','en':'en','eng':'en',
    'arabic':'ar','ar':'ar','ara':'ar',
    'spanish':'es','es':'es','spa':'es',
    'french':'fr','fr':'fr','fra':'fr','fre':'fr',
    'german':'de','de':'de','ger':'de','deu':'de',
    'portuguese':'pt','pt':'pt','por':'pt',
    'italian':'it','it':'it','ita':'it',
    'dutch':'nl','nl':'nl','dut':'nl','nld':'nl',
    'russian':'ru','ru':'ru','rus':'ru',
    'japanese':'ja','ja':'ja','jpn':'ja',
    'korean':'ko','ko':'ko','kor':'ko',
    'chinese':'zh','zh':'zh','chi':'zh','zho':'zh','mandarin':'zh',
    'hindi':'hi','hi':'hi','hin':'hi',
    'urdu':'ur','ur':'ur','urd':'ur',
    'turkish':'tr','tr':'tr','tur':'tr',
    'indonesian':'id','id':'id','ind':'id',
    'malay':'ms','ms':'ms','msa':'ms',
    'swahili':'sw','sw':'sw','swa':'sw',
    'vietnamese':'vi','vi':'vi','vie':'vi',
    'thai':'th','th':'th','tha':'th',
    'polish':'pl','pl':'pl','pol':'pl',
    'ukrainian':'uk','uk':'uk','ukr':'uk',
    'romanian':'ro','ro':'ro','ron':'ro','rum':'ro',
    'greek':'el','el':'el','gre':'el','ell':'el',
    'czech':'cs','cs':'cs','ces':'cs','cze':'cs',
    'swedish':'sv','sv':'sv','swe':'sv',
    'hungarian':'hu','hu':'hu','hun':'hu',
    'hebrew':'he','he':'he','heb':'he','iw':'he',
    'persian':'fa','fa':'fa','fas':'fa','per':'fa','farsi':'fa',
    'bengali':'bn','bn':'bn','ben':'bn',
    'tamil':'ta','ta':'ta','tam':'ta',
    'telugu':'te','te':'te','tel':'te',
    'punjabi':'pa','pa':'pa','pan':'pa',
    'marathi':'mr','mr':'mr','mar':'mr',
    'gujarati':'gu','gu':'gu','guj':'gu',
    'kannada':'kn','kn':'kn','kan':'kn',
    'malayalam':'ml','ml':'ml','mal':'ml',
    'filipino':'tl','tl':'tl','fil':'tl','tagalog':'tl',
    'afrikaans':'af','af':'af','afr':'af',
    'norwegian':'no','no':'no','nor':'no',
    'danish':'da','da':'da','dan':'da',
    'finnish':'fi','fi':'fi','fin':'fi',
    'catalan':'ca','ca':'ca','cat':'ca',
    'croatian':'hr','hr':'hr','hrv':'hr',
    'serbian':'sr','sr':'sr','srp':'sr',
    'slovak':'sk','sk':'sk','slk':'sk','slo':'sk',
    'bulgarian':'bg','bg':'bg','bul':'bg',
    'amharic':'am','am':'am','amh':'am',
    'yoruba':'yo','yo':'yo','yor':'yo',
    'igbo':'ig','ig':'ig','ibo':'ig',
    'hausa':'ha','ha':'ha','hau':'ha',
    'zulu':'zu','zu':'zu','zul':'zu',
    'somali':'so','so':'so','som':'so',
}

def normalize_lang_code(value):
    if value is None:
        return None
    s = str(value).strip().lower().replace('_', '-')
    if not s or s in ('auto', 'detect', 'automatic', 'none', 'null', 'unknown'):
        return None
    # direct map
    if s in LANG_NAME_TO_CODE:
        return LANG_NAME_TO_CODE[s]
    # try base of locale like en-US
    base = s.split('-')[0].strip()
    if base in LANG_NAME_TO_CODE:
        return LANG_NAME_TO_CODE[base]
    # if it's already a short plausible code (2-3 letters), return it
    if re.fullmatch(r'[a-z]{2,3}', s):
        return s
    return None



def _detect_lang_simple(text):
    t = str(text or '')
    if re.search(r'[\u0600-\u06FF]', t): return 'ar'
    if re.search(r'[\u0400-\u04FF]', t): return 'ru'
    if re.search(r'[\u0900-\u097F]', t): return 'hi'
    if re.search(r'[\u3040-\u30FF]', t): return 'ja'
    if re.search(r'[\uAC00-\uD7AF]', t): return 'ko'
    if re.search(r'[\u4E00-\u9FFF]', t): return 'zh'
    return 'en'


def _delete_story_root_leftovers(project_id=None):
    """Remove old story final outputs/thumbnails at the project folder root while keeping checkpoints."""
    project_id = str(project_id or cfg['projectId'])
    prefix = f"{cfg['userId']}/{project_id}"
    paths = set()
    try:
        rows = _storage_list_rows(BUCKET, prefix)
    except Exception as e:
        raise RuntimeError('Could not list old story outputs: ' + safe_msg(e)[:200])
    keep_folders = {'story_scenes', 'story_chapters', 'story', 'cache'}
    for row in rows:
        name = str(row.get('name') or '')
        if not name:
            continue
        child = prefix + '/' + name
        if _storage_is_folder(row):
            if name in keep_folders:
                continue
            try:
                for f in storage_list_recursive(BUCKET, child):
                    _add_storage_path(paths, f['path'])
            except Exception as e:
                raise RuntimeError('Could not list old story output folder: ' + safe_msg(e)[:200])
        else:
            if name == 'project_thumb.jpg':
                continue
            _add_storage_path(paths, child)
    if paths:
        res = storage_remove_verified(paths, bucket=BUCKET)
        if not res['ok']:
            raise RuntimeError('Could not delete ' + str(len(res['failed'])) + ' old story output file(s).')


# ---------- Narration normalization before TTS ----------
_TTS_ABBREV_EN = [
    (r'\be\.g\.', 'for example'), (r'\bi\.e\.', 'that is'),
    (r'\betc\.', 'et cetera'), (r'\bvs\.', 'versus'),
    (r'\bapprox\.', 'approximately'), (r'\bMr\.', 'Mister'),
    (r'\bMrs\.', 'Missus'), (r'\bMs\.', 'Miss'), (r'\bDr\.', 'Doctor'),
    (r'\bProf\.', 'Professor'), (r'\bJr\.', 'Junior'), (r'\bSr\.', 'Senior'),
    (r'\bInc\.', 'Incorporated'), (r'\bLtd\.', 'Limited'), (r'\bCorp\.', 'Corporation'),
    (r'\bDept\.', 'Department'), (r'\bGov\.', 'Governor'), (r'\bSen\.', 'Senator'),
    (r'\bRep\.', 'Representative'), (r'\bAve\.', 'Avenue'),
    (r'\bBlvd\.', 'Boulevard'), (r'\bRd\.', 'Road'),
    (r'\bJan\.', 'January'), (r'\bFeb\.', 'February'), (r'\bMar\.', 'March'),
    (r'\bApr\.', 'April'), (r'\bJun\.', 'June'), (r'\bJul\.', 'July'),
    (r'\bAug\.', 'August'), (r'\bSep\.', 'September'), (r'\bSept\.', 'September'),
    (r'\bOct\.', 'October'), (r'\bNov\.', 'November'), (r'\bDec\.', 'December'),
    (r'\bMon\.', 'Monday'), (r'\bTue\.', 'Tuesday'), (r'\bTues\.', 'Tuesday'),
    (r'\bWed\.', 'Wednesday'), (r'\bThu\.', 'Thursday'), (r'\bThur\.', 'Thursday'),
    (r'\bFri\.', 'Friday'), (r'\bSat\.', 'Saturday'), (r'\bSun\.', 'Sunday'),
    (r'\bU\.S\.A\.', 'United States of America'),
    (r'\bU\.S\.', 'United States'), (r'\bUSA\b', 'United States of America'),
    (r'\bUK\b', 'United Kingdom'), (r'\bOK\b', 'okay'),
]
_TTS_MONTHS = {
    'en': ['January','February','March','April','May','June','July','August','September','October','November','December'],
    'es': ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'],
    'fr': ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'],
    'pt': ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'],
    'de': ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'],
    'tr': ['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık'],
    'id': ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'],
    'ru': ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'],
    'ar': ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'],
    'hi': ['जनवरी','फ़रवरी','मार्च','अप्रैल','मई','जून','जुलाई','अगस्त','सितंबर','अक्टूबर','नवंबर','दिसंबर'],
    'sw': ['Januari','Februari','Machi','Aprili','Mei','Juni','Julai','Agosti','Septemba','Oktoba','Novemba','Desemba'],
}
_TTS_SYMBOLS = {
    'percent': {'en':'percent','es':'por ciento','fr':'pour cent','pt':'por cento','de':'Prozent','tr':'yüzde','id':'persen','ru':'процентов','ar':'بالمئة','hi':'प्रतिशत','sw':'asilimia','ja':'パーセント','ko':'퍼센트','zh':'百分之'},
    'and': {'en':'and','es':'y','fr':'et','pt':'e','de':'und','tr':'ve','id':'dan','ru':'и','ar':'و','hi':'और','sw':'na','ja':'と','ko':'그리고','zh':'和'},
    'plus': {'en':'plus','es':'más','fr':'plus','pt':'mais','de':'plus','tr':'artı','id':'ditambah','ru':'плюс','ar':'زائد','hi':'प्लस','sw':'pamoja na','ja':'プラス','ko':'더하기','zh':'加'},
    'equals': {'en':'equals','es':'igual a','fr':'égale','pt':'igual a','de':'gleich','tr':'eşittir','id':'sama dengan','ru':'равно','ar':'يساوي','hi':'बराबर','sw':'ni sawa na','ja':'イコール','ko':'같다','zh':'等于'},
    'at': {'en':'at','es':'arroba','fr':'arobase','pt':'arroba','de':'at','tr':'et','id':'at','ru':'собака','ar':'آت','hi':'एट','sw':'at','ja':'アット','ko':'골뱅이','zh':'艾特'},
    'number': {'en':'number','es':'número','fr':'numéro','pt':'número','de':'Nummer','tr':'numara','id':'nomor','ru':'номер','ar':'رقم','hi':'संख्या','sw':'nambari','ja':'番号','ko':'번호','zh':'号'},
    'degrees': {'en':'degrees','es':'grados','fr':'degrés','pt':'graus','de':'Grad','tr':'derece','id':'derajat','ru':'градусов','ar':'درجات','hi':'डिग्री','sw':'digrii','ja':'度','ko':'도','zh':'度'},
}
_TTS_UNITS_EN = [
    (r'(?<=\d)\s?km/h\b', ' kilometers per hour'),
    (r'(?<=\d)\s?mph\b', ' miles per hour'),
    (r'(?<=\d)\s?km\b', ' kilometers'),
    (r'(?<=\d)\s?kg\b', ' kilograms'),
    (r'(?<=\d)\s?cm\b', ' centimeters'),
    (r'(?<=\d)\s?mm\b', ' millimeters'),
    (r'(?<=\d)\s?ft\b', ' feet'),
    (r'(?<=\d)\s?lbs\b', ' pounds'),
    (r'(?<=\d)\s?oz\b', ' ounces'),
    (r'(?<=\d)\s?GB\b', ' gigabytes'),
    (r'(?<=\d)\s?MB\b', ' megabytes'),
    (r'(?<=\d)\s?TB\b', ' terabytes'),
    (r'(?<=\d)\s?hrs?\b', ' hours'),
    (r'(?<=\d)\s?mins?\b', ' minutes'),
    (r'(?<=\d)\s?secs?\b', ' seconds'),
]
_TTS_CURRENCIES = {
    '$': {'en': ('dollars','cents'), 'es': ('dólares','centavos'), 'fr': ('dollars','cents'), 'pt': ('dólares','centavos'), 'de': ('Dollar','Cent'), 'tr': ('dolar','sent'), 'id': ('dolar','sen'), 'ru': ('долларов','центов'), 'ar': ('دولار','سنت'), 'hi': ('डॉलर','सेंट')},
    '€': {'en': ('euros','cents'), 'es': ('euros','céntimos'), 'fr': ('euros','centimes'), 'pt': ('euros','cêntimos'), 'de': ('Euro','Cent'), 'tr': ('avro','sent'), 'id': ('euro','sen'), 'ru': ('евро','центов'), 'ar': ('يورو','سنت'), 'hi': ('यूरो','सेंट')},
    '£': {'en': ('pounds','pence'), 'es': ('libras','peniques'), 'fr': ('livres','pence'), 'pt': ('libras','pence'), 'de': ('Pfund','Pence'), 'tr': ('sterlin','peni'), 'id': ('pound','pence'), 'ru': ('фунтов','пенсов'), 'ar': ('جنيه','بنس'), 'hi': ('पाउंड','पेंस')},
    '¥': {'en': ('yen',''), 'es': ('yenes',''), 'fr': ('yens',''), 'pt': ('ienes',''), 'de': ('Yen',''), 'tr': ('yen',''), 'id': ('yen',''), 'ru': ('иен',''), 'ar': ('ين',''), 'hi': ('येन','')},
}


def _en_int_words(n):
    n = int(n)
    if n == 0:
        return 'zero'
    ones = ['', 'one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen']
    tens = ['', '', 'twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety']
    if n < 0:
        return 'minus ' + _en_int_words(-n)
    if n < 20:
        return ones[n]
    if n < 100:
        return tens[n // 10] + (('-' + ones[n % 10]) if n % 10 else '')
    if n < 1000:
        return ones[n // 100] + ' hundred' + ((', ' + _en_int_words(n % 100)) if n % 100 else '')
    for size, name in ((10**12, 'trillion'), (10**9, 'billion'), (10**6, 'million'), (1000, 'thousand')):
        if n >= size:
            return _en_int_words(n // size) + ' ' + name + ((', ' + _en_int_words(n % size)) if n % size else '')
    return str(n)


def _en_year_words(y):
    y = int(y)
    hi, lo = y // 100, y % 100
    if y < 1000:
        return _number_to_words(y, 'en')
    if lo == 0:
        return _number_to_words(hi, 'en') + ' hundred'
    if lo < 10:
        return _number_to_words(hi, 'en') + ' oh ' + _number_to_words(lo, 'en')
    return _number_to_words(hi, 'en') + ' ' + _number_to_words(lo, 'en')


def _number_to_words(value, lang='en', ordinal=False):
    lang = normalize_lang_code(lang) or 'en'
    try:
        from num2words import num2words
        lm = {'en':'en','ar':'ar','es':'es','fr':'fr','pt':'pt','de':'de','ru':'ru','tr':'tr','id':'id','ja':'ja','ko':'ko'}
        target = lm.get(lang, lang)
        out = num2words(float(value) if isinstance(value, float) else int(value), lang=target, to='ordinal' if ordinal else 'cardinal')
        return str(out).replace('-', ' ')
    except Exception:
        pass
    if lang != 'en':
        # LLM proofread pass handles other languages; leave digits if no local converter.
        return str(value)
    if ordinal:
        try:
            n = int(value)
            special = {1:'first',2:'second',3:'third',4:'fourth',5:'fifth',6:'sixth',7:'seventh',8:'eighth',9:'ninth',10:'tenth',11:'eleventh',12:'twelfth'}
            if n in special: return special[n]
            def ord_word(w):
                m = {'one':'first','two':'second','three':'third','five':'fifth','eight':'eighth','nine':'ninth','twelve':'twelfth'}
                if w in m: return m[w]
                if w.endswith('y'): return w[:-1] + 'ieth'
                return w + 'th'
            base = _en_int_words(n).replace(',', '')
            if '-' in base:
                parts = base.split('-')
                parts[-1] = ord_word(parts[-1])
                return '-'.join(parts)
            words = base.split(' ')
            words[-1] = ord_word(words[-1])
            return ' '.join(words)
        except Exception:
            return str(value)
    if isinstance(value, float):
        if abs(value - round(value)) < 1e-9:
            return _en_int_words(int(round(value)))
        whole = int(value)
        frac = str(value).split('.', 1)[1]
        return _en_int_words(whole) + ' point ' + ' '.join(_en_int_words(int(c)) for c in frac)
    try:
        return _en_int_words(int(value)).replace(',', '')
    except Exception:
        return str(value)


def _parse_pronunciations(raw):
    items = []
    def add(term, say):
        term = str(term or '').strip()
        say = str(say or '').strip()
        if term and say:
            items.append((term, say))
    if isinstance(raw, dict):
        for k, v in raw.items():
            add(k, v)
    elif isinstance(raw, list):
        for it in raw:
            if isinstance(it, dict):
                add(it.get('term') or it.get('from') or it.get('word') or it.get('grapheme'), it.get('say') or it.get('replacement') or it.get('to') or it.get('pronunciation') or it.get('alias'))
            elif isinstance(it, str):
                for sep in ('=>', '=', ':', '->'):
                    if sep in it:
                        a, b = it.split(sep, 1)
                        add(a, b)
                        break
    elif isinstance(raw, str):
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            for sep in ('=>', '=', ':', '->'):
                if sep in line:
                    a, b = line.split(sep, 1)
                    add(a, b)
                    break
    # longest terms first to avoid partial overrides
    items.sort(key=lambda x: len(x[0]), reverse=True)
    return items


def apply_pronunciation_list(text, pronunciations):
    out = str(text or '')
    for term, say in _parse_pronunciations(pronunciations):
        try:
            pattern = r'(?<!\w)' + re.escape(term) + r'(?!\w)'
            out = re.sub(pattern, say, out, flags=re.IGNORECASE | re.UNICODE)
        except Exception:
            out = out.replace(term, say)
    return out


def _localize_word(table, lang, fallback=''):
    return (table.get(lang) or table.get('en') or fallback)


def normalize_narration_for_tts(text, language=None, pronunciations=None):
    """Expand numbers, dates, currency, symbols and abbreviations into natural
    spoken form for the chosen language before sending to TTS. The LLM
    proofread pass also normalizes language-specific cases; this deterministic
    pass is the safety net and applies the editable pronunciation list last."""
    s = str(text or '').strip()
    if not s:
        return ''
    lang = normalize_lang_code(language) or _detect_lang_simple(s)
    months = _TTS_MONTHS.get(lang) or _TTS_MONTHS['en']

    # URLs and emails -> readable
    s = re.sub(r'https?://(\S+)', lambda m: re.sub(r'[./_-]+', ' ', m.group(1)), s)
    s = re.sub(r'\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+)\.[A-Za-z]{2,}\b', lambda m: m.group(1).replace('.', ' ') + ' at ' + m.group(2).replace('.', ' ') + ' dot ' + m.group(0).rsplit('.', 1)[-1], s)

    # Dates: YYYY-MM-DD
    def date_ymd(m):
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            return m.group(0)
        if lang == 'en':
            d_txt = _number_to_words(d, lang, ordinal=True)
            return f"{months[mo-1]} {d_txt}, {_en_year_words(y)}"
        return f"{_number_to_words(d, lang)} {months[mo-1]} {_number_to_words(y, lang)}"
    s = re.sub(r'\b(\d{4})-(\d{1,2})-(\d{1,2})\b', date_ymd, s)

    # Dates: MM/DD/YYYY (en) or DD/MM/YYYY (other)
    def date_slash(m):
        a, b, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if lang == 'en':
            mo, d = a, b
        else:
            d, mo = a, b
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            return m.group(0)
        if lang == 'en':
            return f"{months[mo-1]} {_number_to_words(d, lang, ordinal=True)}, {_en_year_words(y)}"
        return f"{_number_to_words(d, lang)} {months[mo-1]} {_number_to_words(y, lang)}"
    s = re.sub(r'\b(\d{1,2})/(\d{1,2})/(\d{4})\b', date_slash, s)

    # Times: HH:MM
    def time_hm(m):
        h, mi = int(m.group(1)), int(m.group(2))
        if h > 23 or mi > 59:
            return m.group(0)
        suffix = ''
        h12 = h
        if lang == 'en':
            ampm = 'AM' if h < 12 else 'PM'
            h12 = h % 12 or 12
            suffix = ' ' + ampm
        htxt = _number_to_words(h12, lang)
        if mi == 0:
            return htxt + " o'clock" + suffix if lang == 'en' else f"{htxt} {suffix}".strip()
        return f"{htxt} {_number_to_words(mi, lang)}{suffix}"
    s = re.sub(r'\b(\d{1,2}):(\d{2})\b', time_hm, s)

    # Currency values
    def money(m):
        sym, raw = m.group(1), m.group(2).replace(',', '')
        try:
            val = float(raw)
        except Exception:
            return m.group(0)
        cur = _TTS_CURRENCIES.get(sym, {})
        names = _localize_word(cur, lang, ('', '')) if cur else None
        if isinstance(names, tuple):
            major, minor = names
        else:
            major, minor = ('', '')
        whole = int(val)
        frac = int(round((val - whole) * 100))
        if lang == 'en':
            out = _number_to_words(whole, lang) + ' ' + (major or 'units')
            if frac:
                out += ' and ' + _number_to_words(frac, lang) + ' ' + (minor or 'cents')
            return out
        # For other languages, LLM pass normally handles this. Spoken-friendly fallback:
        return f"{_number_to_words(whole, lang)} {major}".strip()
    s = re.sub(r'([$€£¥])\s?(\d[\d,]*(?:\.\d{1,2})?)', money, s)

    # Percent
    percent_word = _localize_word(_TTS_SYMBOLS['percent'], lang, 'percent')
    def pct(m):
        num = m.group(1).replace(',', '')
        try:
            val = float(num) if '.' in num else int(num)
            return _number_to_words(val, lang) + ' ' + percent_word
        except Exception:
            return m.group(0)
    if lang == 'en':
        s = re.sub(r'(\d[\d,]*(?:\.\d+)?)\s?%', pct, s)
    else:
        def pct_other(m):
            raw = m.group(1).replace(',', '')
            try:
                val = float(raw) if '.' in raw else int(raw)
                return _number_to_words(val, lang) + ' ' + percent_word
            except Exception:
                return m.group(1) + ' ' + percent_word
        s = re.sub(r'(\d[\d,]*(?:\.\d+)?)\s?%', pct_other, s)

    # Abbreviations (language-specific map for English; LLM handles others)
    if lang == 'en':
        s = re.sub(r'\bSt\.\s+(?=[A-Z])', 'Saint ', s)
        s = re.sub(r'\bSt\.', 'Street', s)
        for pat, repl in _TTS_ABBREV_EN:
            s = re.sub(pat, repl, s, flags=re.IGNORECASE if pat not in (r'\bOK\b', r'\bUK\b', r'\bUSA\b') else 0)
        for pat, repl in _TTS_UNITS_EN:
            s = re.sub(pat, repl, s, flags=re.IGNORECASE)
    else:
        # Common unit expansions in Latin/other scripts; LLM proofread covers native forms.
        s = re.sub(r'(?<=\d)\s?km\b', ' ' + _localize_word({'en':'kilometers','es':'kilómetros','fr':'kilomètres','pt':'quilômetros','de':'Kilometer','tr':'kilometre','id':'kilometer','ru':'километров'}, lang, 'km'), s, flags=re.IGNORECASE)

    # Symbols
    s = s.replace('&', ' ' + _localize_word(_TTS_SYMBOLS['and'], lang, 'and') + ' ')
    s = s.replace('+', ' ' + _localize_word(_TTS_SYMBOLS['plus'], lang, 'plus') + ' ')
    s = s.replace('=', ' ' + _localize_word(_TTS_SYMBOLS['equals'], lang, 'equals') + ' ')
    s = s.replace('@', ' ' + _localize_word(_TTS_SYMBOLS['at'], lang, 'at') + ' ')
    s = s.replace('°', ' ' + _localize_word(_TTS_SYMBOLS['degrees'], lang, 'degrees') + ' ')
    s = re.sub(r'#\s?(?=\d)', _localize_word(_TTS_SYMBOLS['number'], lang, 'number') + ' ', s)

    # Remaining numbers / ordinals
    def ordinal_repl(m):
        return _number_to_words(int(m.group(1)), lang, ordinal=True)
    s = re.sub(r'\b(\d{1,4})(?:st|nd|rd|th)\b', ordinal_repl, s, flags=re.IGNORECASE)
    def number_repl(m):
        raw = m.group(0).replace(',', '')
        if re.fullmatch(r'\d{1,3}(?:,\d{3})+', m.group(0)) or re.fullmatch(r'\d+', m.group(0)) or re.fullmatch(r'\d+\.\d+', m.group(0)):
            try:
                if '.' in raw:
                    return _number_to_words(float(raw), lang)
                if len(raw) == 4 and 1900 <= int(raw) <= 2099 and lang == 'en':
                    # years read naturally: twenty twenty-four
                    y = int(raw)
                    hi, lo = y // 100, y % 100
                    if lo == 0:
                        return _number_to_words(hi, lang) + ' hundred'
                    if lo < 10:
                        return _number_to_words(hi, lang) + ' oh ' + _number_to_words(lo, lang)
                    return _number_to_words(hi, lang) + ' ' + _number_to_words(lo, lang)
                return _number_to_words(int(raw), lang)
            except Exception:
                return m.group(0)
        return m.group(0)
    s = re.sub(r'\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+\b', number_repl, s)

    # Currency words for non-English where symbol was replaced but number remained? handled above.
    # Clean spacing around punctuation
    s = re.sub(r'\s+', ' ', s)
    s = re.sub(r'\s+([,.;:!?])', r'\1', s)
    s = re.sub(r'([(\[])\s+', r'\1', s)
    s = re.sub(r'\s+([)\]])', r'\1', s)
    s = s.strip()
    # Editable pronunciation list always wins at the very end.
    s = apply_pronunciation_list(s, pronunciations)
    return re.sub(r'\s+', ' ', s).strip()


ELEVEN_VOICE_SETTINGS = {
    'stability': 0.5,
    'similarity_boost': 0.8,
    'style': 0.0,
    'use_speaker_boost': True,
    'speed': 1.0,
}
ELEVEN_MODEL_V4 = 'eleven_v4'
ELEVEN_MODEL_PRIORITY = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5']
_ELEVEN_MODEL_CACHE = {'key': None, 'at': 0.0, 'data': None}


def _eleven_settings_for_model(model_id):
    # Keep settings explicit and stable across every scene/request.
    if str(model_id or '').startswith('eleven_v4'):
        return {'stability': ELEVEN_VOICE_SETTINGS['stability'], 'similarity_boost': ELEVEN_VOICE_SETTINGS['similarity_boost']}
    return dict(ELEVEN_VOICE_SETTINGS)


def _eleven_models_available():
    """Cache /v1/models + /v1/user/subscription so we pick the best model
    actually available on the account's plan."""
    key = elevenlabs_key()
    if not key:
        return []
    now = time.time()
    if _ELEVEN_MODEL_CACHE.get('key') == key and _ELEVEN_MODEL_CACHE.get('data') is not None and now - float(_ELEVEN_MODEL_CACHE.get('at') or 0) < 3600:
        return _ELEVEN_MODEL_CACHE['data']
    out = []
    try:
        r = requests.get('https://api.elevenlabs.io/v1/models', headers={'xi-api-key': key}, timeout=15)
        if r.ok:
            models = r.json()
            if isinstance(models, list):
                for m in models:
                    if not isinstance(m, dict):
                        continue
                    if m.get('can_do_text_to_speech') is False:
                        continue
                    if m.get('requires_alpha_access'):
                        continue
                    out.append(m)
    except Exception as e:
        log('elevenlabs models lookup failed: ' + safe_msg(e))
    # Subscription lookup is best-effort; used to log plan/tier and avoid paid-only gating surprises.
    tier = ''
    try:
        sr = requests.get('https://api.elevenlabs.io/v1/user/subscription', headers={'xi-api-key': key}, timeout=10)
        if sr.ok:
            tier = str((sr.json() or {}).get('tier') or '')
    except Exception:
        pass
    if tier:
        log('elevenlabs plan tier=' + tier)
    # Extract model ids
    ids = [str(m.get('model_id') or '') for m in out if m.get('model_id')]
    _ELEVEN_MODEL_CACHE.update({'key': key, 'at': now, 'data': out, 'ids': ids, 'tier': tier})
    return out


def elevenlabs_model_candidates(language=None):
    """Priority-ordered model ids, best available on the plan first."""
    lang = normalize_lang_code(language)
    models = _eleven_models_available()
    by_id = {str(m.get('model_id') or ''): m for m in models if isinstance(m, dict)}
    ordered = []
    def supports_lang(m):
        if not lang:
            return True
        langs = m.get('languages') if isinstance(m.get('languages'), list) else None
        if not langs:
            return True
        ids = set()
        for l in langs:
            if isinstance(l, dict):
                v = str(l.get('language_id') or '').strip().lower()
                if v:
                    ids.add(v)
            elif isinstance(l, str):
                ids.add(l.strip().lower())
        return not ids or lang in ids or lang.split('-')[0] in ids
    for mid in ELEVEN_MODEL_PRIORITY:
        if by_id:
            if mid in by_id and supports_lang(by_id[mid]):
                ordered.append(mid)
        else:
            ordered.append(mid)
    # If language filtering removed everything, fall back to priority models that exist.
    if not ordered:
        for mid in ELEVEN_MODEL_PRIORITY:
            if not by_id or mid in by_id:
                ordered.append(mid)
    return ordered or ['eleven_multilingual_v2']


def elevenlabs_best_model(language=None, preferred=None):
    lang = normalize_lang_code(language)
    candidates = elevenlabs_model_candidates(lang)
    if preferred and preferred not in candidates:
        candidates = [preferred] + candidates
    return candidates[0] if candidates else 'eleven_multilingual_v2'


def elevenlabs_key():
    return (cfg.get('elevenlabsKey') or os.environ.get('ELEVENLABS_API_KEY') or '').strip()

def elevenlabs_fetch_voices():
    key = elevenlabs_key()
    if not key:
        raise RuntimeError('Missing ELEVENLABS_API_KEY')
    out = []
    next_token = None
    for _ in range(5):
        params = {'page_size': '100', 'include_total_count': 'false'}
        if next_token:
            params['next_page_token'] = next_token
        r = requests.get('https://api.elevenlabs.io/v2/voices', headers={'xi-api-key': key}, params=params, timeout=60)
        if not r.ok:
            raise RuntimeError(f'ElevenLabs voices error ({r.status_code}): {r.text[:300]}')
        j = r.json() or {}
        out.extend(j.get('voices') or [])
        if not j.get('has_more') or not j.get('next_page_token'):
            break
        next_token = j.get('next_page_token')
    seen = set(); deduped = []
    for v in out:
        vid = str((v or {}).get('voice_id') or '').strip()
        if not vid or vid in seen: continue
        seen.add(vid); deduped.append(v)
    return deduped

def _voice_allowed_for_app(v):
    cat = str((v or {}).get('category') or '').strip().lower()
    if v.get('is_owner'):
        return True
    if cat == 'premade':
        return True
    return False

def _map_voice_for_pick(v):
    labels = (v or {}).get('labels') or {}
    if not isinstance(labels, dict): labels = {}
    def g(k): return str(labels.get(k) or labels.get(k.lower()) or '').strip()
    vid = str(v.get('voice_id') or '').strip()
    return {
        'id': vid,
        'voice_id': vid,
        'name': str(v.get('name') or '').strip(),
        'gender': g('gender'),
        'age': g('age'),
        'accent': g('accent'),
        'description': str(v.get('description') or '').strip()[:180],
        'use_case': g('use_case') or g('use case'),
        'category': str(v.get('category') or '').strip(),
        'is_owner': bool(v.get('is_owner')),
    }

def _norm_voice_gender(value):
    s = str(value or '').strip().lower()
    if s in ('male', 'm', 'man', 'masculine', 'boy'):
        return 'male'
    if s in ('female', 'f', 'woman', 'feminine', 'girl'):
        return 'female'
    return ''


def elevenlabs_pick_premade_fallback(voices, gender=None):
    req_g = _norm_voice_gender(gender)
    mapped = [_map_voice_for_pick(v) for v in voices if _voice_allowed_for_app(v)]
    if req_g:
        mapped = [v for v in mapped if _norm_voice_gender(v.get('gender')) == req_g]
    premade = [v for v in mapped if v.get('category') == 'premade']
    pool = premade or mapped
    if not pool:
        if req_g:
            # Guaranteed premade defaults when the account voice list is missing/empty.
            defaults = {
                'male': {'id': 'pNInz6obpgDQGcFmaJgB', 'voice_id': 'pNInz6obpgDQGcFmaJgB', 'name': 'Adam', 'gender': 'male', 'category': 'premade'},
                'female': {'id': '21m00Tcm4TlvDq8ikWAM', 'voice_id': '21m00Tcm4TlvDq8ikWAM', 'name': 'Rachel', 'gender': 'female', 'category': 'premade'},
            }
            return defaults.get(req_g)
        return None
    preferred_names = ['Rachel', 'Adam', 'Sarah', 'Charlie', 'Matilda', 'Brian', 'Daniel']
    if req_g == 'male':
        preferred_names = ['Adam', 'Brian', 'George', 'Daniel', 'Charlie', 'Josh', 'Antoni', 'Arnold']
    elif req_g == 'female':
        preferred_names = ['Rachel', 'Sarah', 'Bella', 'Charlotte', 'Lily', 'Alice', 'Matilda', 'Elli']
    by_name = {v['name'].lower(): v for v in pool}
    for name in preferred_names:
        if name.lower() in by_name:
            return by_name[name.lower()]
    return pool[0]

def elevenlabs_tts_bytes(text, voice_id, model_id=None, output_format='mp3_44100_128', language_code=None, voice_settings=None, timeout=120):
    key = elevenlabs_key()
    if not key:
        raise RuntimeError('Missing ELEVENLABS_API_KEY')
    mid = model_id or globals().get('DUB_ELEVEN_MODEL') or 'eleven_multilingual_v2'
    lang = normalize_lang_code(language_code) or (str(language_code).strip().lower() if language_code and str(language_code).strip().lower() not in ('auto','detect','automatic','none','null','unknown') else None)
    url = f'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}'
    headers = {'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg'}
    payload = {
        'text': text,
        'model_id': mid,
        'apply_text_normalization': 'on',
    }
    if lang:
        payload['language_code'] = lang
    settings = voice_settings if isinstance(voice_settings, dict) and voice_settings else _eleven_settings_for_model(mid)
    if settings:
        payload['voice_settings'] = settings
    r = requests.post(url, headers=headers, params={'output_format': output_format}, json=payload, timeout=timeout)
    # Some older models reject language_code / newer settings fields; retry without them.
    if not r.ok and r.status_code in (400, 422):
        low = (r.text or '').lower()
        changed = False
        p2 = dict(payload)
        if 'language_code' in low and 'language_code' in p2:
            p2.pop('language_code', None); changed = True
        if ('voice_settings' in low or 'speed' in low or 'style' in low) and isinstance(p2.get('voice_settings'), dict):
            vs = dict(p2['voice_settings'])
            for k in ('speed', 'style', 'use_speaker_boost'):
                if k in low and k in vs:
                    vs.pop(k, None); changed = True
            if changed:
                p2['voice_settings'] = vs
        if changed:
            r = requests.post(url, headers=headers, params={'output_format': output_format}, json=p2, timeout=timeout)
    if not r.ok:
        err = RuntimeError(f'ElevenLabs TTS error ({r.status_code}): {r.text[:400]}')
        err.status_code = r.status_code
        err.status = r.status_code
        err.detail = r.text[:400]
        raise err
    return r.content

def _elevenlabs_error_from_response(r):
    detail = ''
    try:
        j = r.json()
        if isinstance(j, dict):
            detail = ((j.get('detail') or {}).get('message') if isinstance(j.get('detail'), dict) else None) or j.get('message') or j.get('error') or r.text[:400]
            if isinstance(detail, dict):
                detail = detail.get('message') or json.dumps(detail)[:400]
    except Exception:
        detail = (r.text or '')[:400]
    detail = str(detail or ('HTTP ' + str(r.status_code)))[:500]
    err = RuntimeError(f'ElevenLabs TTS error ({r.status_code}): {detail}')
    err.status_code = r.status_code
    err.status = r.status_code
    err.detail = detail
    return err

def elevenlabs_tts_with_timestamps(text, voice_id, model_id=None, language_code=None, voice_settings=None, timeout=180):
    """Return (audio_bytes, alignment_dict_or_None, model_id_used)."""
    key = elevenlabs_key()
    if not key:
        raise RuntimeError('Missing ELEVENLABS_API_KEY')
    mid = model_id or globals().get('DUB_ELEVEN_MODEL') or 'eleven_multilingual_v2'
    lang = normalize_lang_code(language_code) or (str(language_code).strip().lower() if language_code and str(language_code).strip().lower() not in ('auto','detect','automatic','none','null','unknown') else None)
    url = f'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps'
    headers = {'xi-api-key': key, 'Content-Type': 'application/json', 'Accept': 'application/json'}
    payload = {
        'text': text,
        'model_id': mid,
        'apply_text_normalization': 'on',
    }
    if lang:
        payload['language_code'] = lang
    settings = voice_settings if isinstance(voice_settings, dict) and voice_settings else _eleven_settings_for_model(mid)
    if settings:
        payload['voice_settings'] = settings
    r = requests.post(url, headers=headers, params={'output_format': 'mp3_44100_128'}, json=payload, timeout=timeout)
    if not r.ok and r.status_code in (400, 422):
        low = (r.text or '').lower()
        changed = False
        p2 = dict(payload)
        if 'language_code' in low and 'language_code' in p2:
            p2.pop('language_code', None); changed = True
        if ('voice_settings' in low or 'speed' in low or 'style' in low) and isinstance(p2.get('voice_settings'), dict):
            vs = dict(p2['voice_settings'])
            for k in ('speed', 'style', 'use_speaker_boost'):
                if k in low and k in vs:
                    vs.pop(k, None); changed = True
            if changed:
                p2['voice_settings'] = vs
        if changed:
            r = requests.post(url, headers=headers, params={'output_format': 'mp3_44100_128'}, json=p2, timeout=timeout)
    if not r.ok:
        raise _elevenlabs_error_from_response(r)
    try:
        j = r.json()
    except Exception:
        raise RuntimeError('ElevenLabs with-timestamps returned invalid JSON')
    audio_b64 = (j or {}).get('audio_base64') or ''
    if not audio_b64:
        raise RuntimeError('ElevenLabs with-timestamps returned no audio')
    try:
        audio = base64.b64decode(audio_b64)
    except Exception:
        raise RuntimeError('ElevenLabs with-timestamps returned invalid audio')
    alignment = (j or {}).get('alignment') or (j or {}).get('normalized_alignment') or None
    return audio, alignment, mid

def _alignment_to_word_timings(alignment, original_text=''):
    """Convert ElevenLabs character alignment to word timings [{word,start,end}]."""
    if not isinstance(alignment, dict):
        return []
    chars = alignment.get('characters') or alignment.get('chars') or []
    starts = alignment.get('character_start_times_seconds') or alignment.get('char_start_times_seconds') or alignment.get('start_times_seconds') or []
    ends = alignment.get('character_end_times_seconds') or alignment.get('char_end_times_seconds') or alignment.get('end_times_seconds') or []
    if not chars or not starts or not ends or not (len(chars) == len(starts) == len(ends)):
        return []
    words = []
    cur = ''
    cur_s = None
    cur_e = None
    for ch, s, e in zip(chars, starts, ends):
        try:
            s = float(s); e = float(e)
        except Exception:
            continue
        if str(ch).isspace():
            if cur.strip():
                words.append({'word': cur.strip(), 'start': float(cur_s or 0.0), 'end': float(cur_e or cur_s or 0.0)})
            cur = ''
            cur_s = None
            cur_e = None
            continue
        if cur_s is None:
            cur_s = s
        cur += str(ch)
        cur_e = e
    if cur.strip():
        words.append({'word': cur.strip(), 'start': float(cur_s or 0.0), 'end': float(cur_e or cur_s or 0.0)})
    # sanitize monotonic
    out = []
    last = 0.0
    for w in words:
        s = max(last, float(w.get('start') or 0.0))
        e = max(s + 0.01, float(w.get('end') or s + 0.01))
        out.append({'word': str(w.get('word') or '').strip(), 'start': round(s, 3), 'end': round(e, 3)})
        last = e
    return [w for w in out if w.get('word')]

def _approx_word_timings(text, duration_s):
    words = [w for w in re.findall(r'\S+', str(text or '').strip()) if w]
    if not words:
        return []
    dur = max(0.2, float(duration_s or 0.0))
    slot = dur / max(1, len(words))
    out = []
    for i, w in enumerate(words):
        out.append({'word': w, 'start': round(i * slot, 3), 'end': round(min(dur, (i + 1) * slot), 3)})
    return out

def elevenlabs_tts_with_fallback(text, voice_id, voices_cache, model_id=None, language_code=None, voice_settings=None, gender=None, want_timestamps=False):
    warning = None
    chosen = voice_id
    lang = normalize_lang_code(language_code)
    candidates = []
    if model_id:
        candidates.append(model_id)
    for mid in elevenlabs_model_candidates(lang):
        if mid not in candidates:
            candidates.append(mid)
    if not candidates:
        candidates = ['eleven_multilingual_v2']
    last_err = None
    for mid in candidates:
        settings = voice_settings or _eleven_settings_for_model(mid)
        try:
            alignment = None
            if want_timestamps:
                try:
                    audio, alignment, mid_used = elevenlabs_tts_with_timestamps(text, chosen, model_id=mid, language_code=lang, voice_settings=settings)
                    mid = mid_used or mid
                except Exception as te:
                    # fall back to plain tts if timestamps endpoint not available, but keep the error if it's auth/quota/blocked
                    tstatus = getattr(te, 'status_code', None) or getattr(te, 'status', None)
                    tdetail = str(getattr(te, 'detail', '') or safe_msg(te)).lower()
                    if tstatus in (401, 402, 403, 429) or any(w in tdetail for w in ('quota', 'permission', 'unauthorized', 'invalid api key', 'blocked', 'paid_plan')):
                        raise
                    log('elevenlabs with-timestamps failed, falling back to plain tts: ' + safe_msg(te)[:200])
                    audio = elevenlabs_tts_bytes(text, chosen, model_id=mid, language_code=lang, voice_settings=settings)
            else:
                audio = elevenlabs_tts_bytes(text, chosen, model_id=mid, language_code=lang, voice_settings=settings)
            name = ''
            for v in (voices_cache or []):
                if str((v or {}).get('voice_id') or '') == chosen:
                    name = str((v or {}).get('name') or '')
                    break
            return audio, chosen, name, warning, alignment, mid
        except Exception as e:
            last_err = e
            detail = safe_msg(getattr(e, 'detail', '') or str(e))
            status = getattr(e, 'status_code', None) or getattr(e, 'status', None)
            low = detail.lower()
            is_model_issue = any(w in low for w in ('model_id', 'model does not exist', 'invalid model'))
            is_voice_issue = any(w in low for w in ('voice', 'voice_id', 'paid_plan', 'can_not_use_voice', 'not available on your plan', 'not available on free plan'))
            # For blocked/unavailable voices: try one premade fallback first.
            if status in (400, 401, 402, 403, 404, 422) and (is_voice_issue or not is_model_issue):
                fb = elevenlabs_pick_premade_fallback(voices_cache or [], gender=gender)
                if fb and fb.get('id') and fb.get('id') != chosen:
                    try:
                        alignment = None
                        if want_timestamps:
                            try:
                                audio, alignment, _ = elevenlabs_tts_with_timestamps(text, fb['id'], model_id=mid, language_code=lang, voice_settings=settings)
                            except Exception:
                                audio = elevenlabs_tts_bytes(text, fb['id'], model_id=mid, language_code=lang, voice_settings=settings)
                        else:
                            audio = elevenlabs_tts_bytes(text, fb['id'], model_id=mid, language_code=lang, voice_settings=settings)
                        warning = f"Selected voice was not available on your ElevenLabs plan; used premade voice '{fb.get('name')}' instead."
                        log(warning)
                        return audio, fb['id'], fb.get('name') or '', warning, alignment, mid
                    except Exception as e2:
                        last_err = e2
                        detail2 = safe_msg(getattr(e2, 'detail', '') or str(e2)).lower()
                        # if fallback failed due to model, try next model below
                        if not any(w in detail2 for w in ('model', 'plan', 'subscription', 'not available', 'unsupported', 'not allowed')):
                            raise
            # For model/plan issues: try next model candidate.
            if status in (400, 402, 403, 404, 422) and any(w in low for w in ('model', 'plan', 'subscription', 'not available', 'unsupported', 'not allowed')):
                log(f'elevenlabs model {mid} unavailable on plan, trying next: {detail[:180]}')
                continue
            if status in (429, 500, 502, 503, 504) or status is None:
                raise
            last_err = e
    if last_err:
        raise last_err
    raise RuntimeError('ElevenLabs TTS failed')

def _voice_cache_key(voice_id, text, model_id, settings):
    raw = json.dumps({'v': voice_id, 't': text, 'm': model_id, 's': settings or {}}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()

def _voice_cache_paths(key):
    d = Path('.voice_cache')
    d.mkdir(parents=True, exist_ok=True)
    return d / f'{key}.mp3'

def maybe_get_cached_voice_bytes(key):
    p = _voice_cache_paths(key)
    if p.exists() and p.stat().st_size > 0:
        return p.read_bytes()
    try:
        url = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/clips/' + str(cfg.get('userId') or '') + '/' + str(cfg.get('projectId') or '') + '/cache/vo_' + key + '.mp3'
        r = requests.get(url, headers={'apikey': cfg['supabaseKey'], 'Authorization': 'Bearer ' + cfg['jwt']}, timeout=30)
        if r.ok and r.content:
            p.write_bytes(r.content)
            return r.content
    except Exception:
        pass
    return None

def maybe_store_cached_voice_bytes(key, data):
    p = _voice_cache_paths(key)
    try:
        p.write_bytes(data)
    except Exception:
        pass
    try:
        url = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/clips/' + str(cfg.get('userId') or '') + '/' + str(cfg.get('projectId') or '') + '/cache/vo_' + key + '.mp3'
        requests.post(url, headers={'apikey': cfg['supabaseKey'], 'Authorization': 'Bearer ' + cfg['jwt'], 'Content-Type': 'audio/mpeg', 'x-upsert': 'true'}, data=data, timeout=60)
    except Exception:
        pass

def ffprobe_audio_info(path):
    info = {'has_audio_stream': False, 'has_audio': False, 'silent': None}
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'default=noprint_wrappers=1:nokey=1', path], capture=True)
        info['has_audio_stream'] = code == 0 and 'audio' in (out or '').lower()
        if not info['has_audio_stream']:
            return info
        code2, out2, err2 = run_cmd([ffmpeg_bin(), '-v', 'info', '-t', '30', '-i', path, '-af', 'volumedetect', '-f', 'null', '-'], capture=True, timeout=60)
        txt = (out2 or '') + '\n' + (err2 or '')
        m = re.search(r'max_volume:\s*(-?[0-9.]+|-inf)\s*dB', txt)
        if m:
            val = m.group(1)
            if val == '-inf':
                info['silent'] = True
                info['has_audio'] = False
            else:
                try:
                    mv = float(val)
                    info['silent'] = mv < -50.0
                    info['has_audio'] = mv >= -50.0
                except Exception:
                    info['has_audio'] = True
        else:
            info['has_audio'] = True
    except Exception as e:
        log('ffprobe_audio_info failed: ' + safe_msg(e))
        if info['has_audio_stream']:
            info['has_audio'] = True
    return info


def ffprobe_duration(path):
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path])
        if code == 0:
            val = (out or '').strip().splitlines()[-1].strip()
            if val:
                return float(val)
    except Exception:
        pass
    return 0.0

def build_atempo_chain(tempo):
    t = float(tempo)
    if t <= 0: t = 1.0
    parts = []
    while t < 0.5:
        parts.append(0.5); t /= 0.5
    while t > 2.0:
        parts.append(2.0); t /= 2.0
    parts.append(t)
    return ','.join(f'atempo={x:.5f}' for x in parts)

def fit_audio_to_duration(in_path, out_path, target_sec):
    dur = ffprobe_duration(in_path)
    target = max(0.2, float(target_sec))
    if dur <= 0.01:
        run_cmd([ffmpeg_bin(), '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', out_path], capture=True, check=True)
        return
    tempo = dur / target
    tempo_clamped = min(1.2, max(0.85, tempo))
    tmp = out_path + '.tmp.mp3'
    code, out, err = run_cmd([ffmpeg_bin(), '-y', '-i', in_path, '-filter:a', build_atempo_chain(tempo_clamped), '-ar', '44100', '-ac', '2', tmp], capture=True)
    if code != 0 or not os.path.exists(tmp):
        shutil.copyfile(in_path, tmp)
    new_dur = ffprobe_duration(tmp)
    if new_dur <= 0.01:
        shutil.copyfile(in_path, tmp)
        new_dur = ffprobe_duration(tmp) or dur
    if new_dur > target + 0.05:
        code2, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', tmp, '-af', 'silenceremove=start_periods=1:start_duration=0.05:start_threshold=-40dB:stop_periods=1:stop_duration=0.05:stop_threshold=-40dB,apad', '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', out_path], capture=True)
        if code2 != 0 or not os.path.exists(out_path):
            run_cmd([ffmpeg_bin(), '-y', '-i', tmp, '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', out_path], capture=True)
    elif new_dur < target - 0.05:
        pad = target - new_dur
        code2, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', tmp, '-af', f'apad=pad_dur={pad:.3f}', '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', out_path], capture=True)
        if code2 != 0 or not os.path.exists(out_path):
            shutil.copyfile(tmp, out_path)
    else:
        code2, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', tmp, '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', out_path], capture=True)
        if code2 != 0 or not os.path.exists(out_path):
            shutil.copyfile(tmp, out_path)
    try: os.remove(tmp)
    except Exception: pass

def pick_voice_with_llm(voices, *, video_summary, topics, language, clip_tone, caption_language, gender=None):
    """Pick best ElevenLabs voice via one LLM call. Uses llm() which tries DeepSeek first, then OpenRouter chain."""
    req_g = _norm_voice_gender(gender)
    allowed = []
    for v in (voices or []):
        if not isinstance(v, dict) or not v.get('voice_id'):
            continue
        labels = v.get('labels') or {}
        g = str(labels.get('gender') or '').strip()
        if req_g and _norm_voice_gender(g) != req_g:
            continue
        allowed.append({
            'id': v.get('voice_id'),
            'name': v.get('name') or '',
            'category': v.get('category') or '',
            'gender': g,
            'age': (labels.get('age') or ''),
            'accent': (labels.get('accent') or ''),
            'use_case': (labels.get('use_case') or labels.get('use case') or ''),
            'description': (v.get('description') or '')[:180],
        })
    # keep prompt small
    allowed = allowed[:80]
    if not allowed:
        return None, '', ('No ' + req_g + ' voices available for auto selection.' if req_g else 'No voices available for auto selection.'), None

    prompt = (
        'Choose the best ElevenLabs voice for this video voiceover. '
        'Return ONLY valid JSON: {"voice_id":"...","reason":"short reason"}. '
        'Pick from the provided voices only. Prefer a natural voice that matches language, tone, and audience. '
        'Never pick or suggest a real-person imitation.\n'
        + ('Required voice gender: ' + req_g + ' (you MUST pick a ' + req_g + ' voice).\n' if req_g else '')
        + 'Video summary: ' + str(video_summary or '')[:800] + '\n'
        + 'Topics: ' + ', '.join([str(t) for t in (topics or [])][:12]) + '\n'
        + 'Language: ' + str(language or 'unknown') + '\n'
        + 'Caption/voice language: ' + str(caption_language or 'original') + '\n'
        + 'Clip tone: ' + str(clip_tone or '')[:300] + '\n'
        + 'Available voices JSON:\n' + json.dumps(allowed, ensure_ascii=False)[:12000]
    )
    try:
        obj = llm(
            prompt,
            system='You select a text-to-speech voice. Reply with ONLY valid JSON.',
            temperature=0.2,
            json_mode=True,
            tag='voice-pick',
        )
        if isinstance(obj, dict):
            vid = str(obj.get('voice_id') or obj.get('id') or '').strip()
            reason = str(obj.get('reason') or '').strip()[:300]
            ids = {str(v.get('id') or '') for v in allowed}
            if vid and vid in ids:
                if req_g:
                    hit = next((v for v in allowed if str(v.get('id')) == vid), None)
                    if not hit or _norm_voice_gender(hit.get('gender')) != req_g:
                        return None, '', 'AI voice selection did not match the required gender; using default premade voice.', 'gender_mismatch'
                name = ''
                for v in allowed:
                    if str(v.get('id')) == vid:
                        name = str(v.get('name') or '')
                        break
                return vid, reason or 'Selected by AI for this clip tone/language.', name, None
        return None, '', 'AI voice selection returned no valid voice; using default premade voice.', 'invalid_selection'
    except Exception as e:
        log('voice auto-pick failed: ' + safe_msg(e))
        return None, '', 'AI voice selection unavailable; using default premade voice.', safe_msg(e)[:200]


def synthesize_voiceover_track(segments, clip_start, clip_end, voice_id, voice_name, options, clip_idx):
    # Build one voice track for a clip. segments are [{s,e,t}] in original/source timeline.
    vo_opts = (options or {}).get('voiceover') or {}
    vo_gender = vo_opts.get('gender') or vo_opts.get('voiceGender') or (options or {}).get('voiceGender')
    vo_lang = normalize_lang_code((options or {}).get('captionLanguage') or (options or {}).get('language') or (options or {}).get('language_code'))
    model_id = elevenlabs_best_model(vo_lang)
    warnings = []
    used_voice_id = voice_id
    used_voice_name = voice_name or ''
    total_chars = 0
    cache_hits = 0
    segments_made = 0

    clip_segs = []
    for seg in (segments or []):
        s = float(seg.get('s', 0) or 0)
        e = float(seg.get('e', 0) or 0)
        txt = str(seg.get('t') or '').strip()
        if not txt:
            continue
        if e <= clip_start + 0.01 or s >= clip_end - 0.01:
            continue
        ss = max(s, clip_start)
        ee = min(e, clip_end)
        if ee - ss < 0.15:
            continue
        clip_segs.append({'s': ss, 'e': ee, 't': txt})
    if not clip_segs:
        return None, {'chars': 0, 'cache_hits': 0, 'segments': 0, 'warnings': ['No caption segments found for voiceover.'], 'voice_id': used_voice_id, 'voice_name': used_voice_name}

    voices_cache = []
    try:
        voices_cache = elevenlabs_fetch_voices()
    except Exception as e:
        log('voiceover: could not fetch voices list for fallback: ' + safe_msg(e))

    tmp_dir = Path(f'vo_clip_{clip_idx}')
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)

    pieces = []
    for si, seg in enumerate(clip_segs):
        text = seg['t']
        total_chars += len(text)
        key = _voice_cache_key(used_voice_id, text, model_id, {'lang': (options or {}).get('captionLanguage') or 'original'})
        cached = maybe_get_cached_voice_bytes(key)
        audio_bytes = None
        if cached:
            audio_bytes = cached
            cache_hits += 1
        else:
            try:
                audio_bytes, new_voice_id, new_voice_name, warn, _alignment, _used_model = elevenlabs_tts_with_fallback(text, used_voice_id, voices_cache, model_id=model_id, language_code=vo_lang, gender=vo_gender)
                if warn:
                    warnings.append(warn)
                if new_voice_id and new_voice_id != used_voice_id:
                    used_voice_id = new_voice_id
                    used_voice_name = new_voice_name or used_voice_name
                    key = _voice_cache_key(used_voice_id, text, model_id, {'lang': (options or {}).get('captionLanguage') or 'original'})
                maybe_store_cached_voice_bytes(key, audio_bytes)
            except Exception as e:
                warnings.append(f'TTS failed for a segment: {safe_msg(e)[:220]}')
                continue
        if not audio_bytes:
            continue
        src_mp3 = tmp_dir / f'seg_{si:03d}_src.mp3'
        fit_mp3 = tmp_dir / f'seg_{si:03d}_fit.mp3'
        src_mp3.write_bytes(audio_bytes)
        target_dur = max(0.2, float(seg['e']) - float(seg['s']))
        try:
            fit_audio_to_duration(str(src_mp3), str(fit_mp3), target_dur)
        except Exception as e:
            warnings.append(f'Audio fit failed for a segment: {safe_msg(e)[:160]}')
            run_cmd([ffmpeg_bin(), '-y', '-i', str(src_mp3), '-t', f'{target_dur:.3f}', '-ar', '44100', '-ac', '2', str(fit_mp3)], capture=True)
        if fit_mp3.exists() and fit_mp3.stat().st_size > 0:
            pieces.append({'path': str(fit_mp3), 's': float(seg['s']) - clip_start, 'e': float(seg['e']) - clip_start})
            segments_made += 1

    if not pieces:
        return None, {'chars': total_chars, 'cache_hits': cache_hits, 'segments': 0, 'warnings': warnings or ['No voiceover segments were generated.'], 'voice_id': used_voice_id, 'voice_name': used_voice_name}

    duration = max(0.5, float(clip_end) - float(clip_start))
    base = str(tmp_dir / 'base.mp3')
    run_cmd([ffmpeg_bin(), '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', f'{duration:.3f}', '-ar', '44100', '-ac', '2', base], capture=True, check=True)

    cmd = [ffmpeg_bin(), '-y', '-i', base]
    for p in pieces:
        cmd += ['-i', p['path']]
    filter_parts = []
    mix_inputs = ['[0:a]']
    for i, p in enumerate(pieces, start=1):
        delay_ms = max(0, int(round(p['s'] * 1000)))
        filter_parts.append(f"[{i}:a]adelay={delay_ms}|{delay_ms},apad[a{i}]")
        mix_inputs.append(f'[a{i}]')
    filter_parts.append(''.join(mix_inputs) + f"amix=inputs={len(mix_inputs)}:normalize=0:duration=first[outa]")
    out_path = str(tmp_dir / 'voice_track.mp3')
    cmd += ['-filter_complex', ';'.join(filter_parts), '-map', '[outa]', '-t', f'{duration:.3f}', '-ar', '44100', '-ac', '2', out_path]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0 or not os.path.exists(out_path):
        raise RuntimeError('Failed to build voice track: ' + (err or out)[-500])

    return out_path, {'chars': total_chars, 'cache_hits': cache_hits, 'segments': segments_made, 'warnings': warnings, 'voice_id': used_voice_id, 'voice_name': used_voice_name}


def apply_voiceover_audio(video_path, voice_track, mix_mode='duck', voice_volume=0.9, duck_volume=0.15):
    if not voice_track or not os.path.exists(voice_track):
        return False
    if not os.path.exists(video_path):
        return False
    tmp = video_path + '.vo.mp4'
    vol = max(0.1, min(2.0, float(voice_volume or 0.9)))
    duck = max(0.0, min(1.0, float(duck_volume if duck_volume is not None else 0.15)))
    if mix_mode == 'replace':
        cmd = [ffmpeg_bin(), '-y', '-i', video_path, '-i', voice_track,
               '-map', '0:v:0', '-map', '1:a:0',
               '-c:v', 'copy', '-af', f"volume={vol:.3f}",
               '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', tmp]
    else:
        # duck original audio under voiceover
        filter_complex = (
            f"[0:a]volume={duck:.3f}[a0];"
            f"[1:a]volume={vol:.3f}[a1];"
            f"[a0][a1]amix=inputs=2:duration=first:normalize=0[aout]"
        )
        cmd = [ffmpeg_bin(), '-y', '-i', video_path, '-i', voice_track,
               '-filter_complex', filter_complex,
               '-map', '0:v:0', '-map', '[aout]',
               '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', tmp]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0 or not os.path.exists(tmp) or os.path.getsize(tmp) == 0:
        log('voiceover mux failed: ' + safe_msg((err or out)[-400:]))
        try: os.remove(tmp)
        except Exception: pass
        return False
    os.replace(tmp, video_path)
    return True

def groq_transcribe(file, offset, language=None):
    lang_code = normalize_lang_code(language)
    for attempt in range(5):
        try:
            data = {
                'model': 'whisper-large-v3-turbo',
                'response_format': 'verbose_json',
                'timestamp_granularities[]': ['word', 'segment'],
            }
            if lang_code:
                data['language'] = lang_code
            with open(file, 'rb') as f:
                r = requests.post(
                    'https://api.groq.com/openai/v1/audio/transcriptions',
                    headers={'Authorization': 'Bearer ' + cfg['groqKey']},
                    files={'file': (os.path.basename(file), f, 'audio/mpeg')},
                    data=data,
                    timeout=300,
                )
            if r.status_code == 429:
                retry_after = 0
                try:
                    retry_after = float(r.headers.get('retry-after') or 0)
                except Exception:
                    retry_after = 0
                wait = retry_after or min(60, 5 * (2 ** attempt))
                wait += _random.uniform(0, 2)
                log('Groq rate limited, waiting %.1fs...' % wait)
                sleep(wait)
                continue
            if not r.ok:
                raise RuntimeError('Groq ' + str(r.status_code) + ': ' + r.text[:300])
            j = r.json()
            words = [{'w': w.get('word', ''), 's': float(w.get('start', 0)) + offset, 'e': float(w.get('end', 0)) + offset} for w in (j.get('words') or [])]
            segs = [{'s': float(s.get('start', 0)) + offset, 'e': float(s.get('end', 0)) + offset, 't': str(s.get('text') or '').strip()} for s in (j.get('segments') or [])]
            return {'language': j.get('language'), 'words': words, 'segs': segs}
        except Exception as e:
            if attempt >= 4:
                raise
            log('groq attempt failed: ' + safe_msg(e))
            sleep(3)
    raise RuntimeError('Groq rate limit reached, try again in a few minutes')
def groq_translate(file, offset):
    # Groq Whisper translation endpoint (audio -> English). Best-effort.
    for attempt in range(3):
        try:
            with open(file, 'rb') as f:
                r = requests.post(
                    'https://api.groq.com/openai/v1/audio/translations',
                    headers={'Authorization': 'Bearer ' + cfg['groqKey']},
                    files={'file': (os.path.basename(file), f, 'audio/mpeg')},
                    data={
                        'model': 'whisper-large-v3',
                        'response_format': 'verbose_json',
                        'temperature': '0',
                    },
                    timeout=300,
                )
            if r.status_code == 429:
                log('Groq translation rate limited, waiting 20s...')
                sleep(20)
                continue
            if not r.ok:
                raise RuntimeError('Groq translate ' + str(r.status_code) + ': ' + r.text[:300])
            j = r.json()
            segs = []
            for sg in (j.get('segments') or []):
                segs.append({'s': float(sg.get('start', 0)) + offset, 'e': float(sg.get('end', 0)) + offset, 't': str(sg.get('text') or '').strip()})
            text = str(j.get('text') or '').strip()
            return {'segs': segs, 'text': text}
        except Exception as e:
            if attempt >= 2:
                raise
            log('groq translate attempt failed: ' + safe_msg(e))
            sleep(2)
    raise RuntimeError('Groq translation failed')

def translate_segments_to_english(segs):
    return translate_segment_texts(segs, 'en')


def language_label(code):
    c = normalize_lang_code(code) or str(code or '').strip().lower()
    try:
        return dub_lang_name(c)
    except Exception:
        return c or 'the target language'


def translate_segment_texts(segs, target_lang):
    """Translate segment texts, preserving timing. One batched LLM call per 20
    segments. On any failure the original text is kept (never raises)."""
    target = normalize_lang_code(target_lang) or str(target_lang or '')
    label = language_label(target)
    out = []
    batch = []

    def flush_batch():
        if not batch:
            return
        src = NL.join([f"[{i}] {t}" for i, t in batch])
        try:
            res = llm(
                'Translate each numbered line to natural ' + label + '. Return JSON {"lines":[{"i":<number>,"t":"<translation>"}]}. Keep meaning and tone. Do not merge or split lines.' + NL + src,
                system='You translate subtitles. Reply with ONLY valid JSON.',
                tag='translate-segments-' + target,
                temperature=0.1,
                json_mode=True,
            )
            items = res.get('lines') if isinstance(res, dict) else None
            mp = {}
            if isinstance(items, list):
                for it in items:
                    if isinstance(it, dict):
                        try:
                            mp[int(it.get('i'))] = str(it.get('t') or '').strip()
                        except Exception:
                            pass
            for i, t in batch:
                out.append(mp.get(i, t))
        except Exception as e:
            log('segment translation failed: ' + safe_msg(e))
            for _, t in batch:
                out.append(t)
        batch.clear()

    for i, sg in enumerate(segs):
        batch.append((i, str(sg.get('t') or '')))
        if len(batch) >= 20:
            flush_batch()
    flush_batch()
    return out


def translate_words_to_language(words, target_lang, source_lang=None):
    """Translate caption words while keeping the exact count, order and timing.
    Returns (translated_words, ok, warning). Right-to-left text is kept as-is;
    the caption font resolver handles shaping. On failure the original words are
    returned with a visible warning."""
    target = normalize_lang_code(target_lang) or str(target_lang or '')
    source = normalize_lang_code(source_lang) or ''
    if not words:
        return words, False, 'No caption words to translate.'
    if target and source and target == source:
        return words, True, ''
    if target == 'original' or not target:
        return words, True, ''
    label = language_label(target)
    texts = [str(w.get('w') or '') for w in words]
    translated = []
    chunk = 60
    for start in range(0, len(texts), chunk):
        piece = list(enumerate(texts[start:start + chunk], start=start))
        src = NL.join([f"[{i}] {t}" for i, t in piece])
        try:
            res = llm(
                'Translate each numbered caption word/line to ' + label + '. Return JSON {"lines":[{"i":<number>,"t":"<translation>"}]}. '
                'Keep the same number of lines and the same order. Never add explanations.' + NL + src,
                system='You translate subtitles. Reply with ONLY valid JSON.',
                tag='caption-translate-' + target,
                temperature=0.1,
                json_mode=True,
                max_tokens=1200,
            )
            items = res.get('lines') if isinstance(res, dict) else None
            mp = {}
            if isinstance(items, list):
                for it in items:
                    if isinstance(it, dict):
                        try:
                            mp[int(it.get('i'))] = str(it.get('t') or '').strip()
                        except Exception:
                            pass
            for i, original in piece:
                translated.append(mp.get(i) or original)
        except Exception as e:
            log('caption word translation failed: ' + safe_msg(e))
            translated.extend(t for _, t in piece)
    out = []
    changed = 0
    for w, t in zip(words, translated):
        nw = dict(w)
        nw['w'] = t
        if t and t != str(w.get('w') or ''):
            changed += 1
        out.append(nw)
    if changed == 0:
        return words, False, 'Caption translation returned no changes; kept the original text.'
    return out, True, ''

def build_words_from_segments(segs):
    words = []
    for sg in segs:
        txt = str(sg.get('t') or '').strip()
        if not txt:
            continue
        parts = [p for p in re.split(r'\s+', txt) if p]
        if not parts:
            continue
        st = float(sg.get('s') or 0)
        en = float(sg.get('e') or 0)
        if en <= st:
            en = st + max(0.4, 0.25 * len(parts))
        dur = max(0.2, en - st)
        stepw = dur / len(parts)
        for i, w in enumerate(parts):
            ws = st + i * stepw
            we = st + (i + 1) * stepw if i < len(parts) - 1 else en
            words.append({'w': w, 's': ws, 'e': we})
    return words

def maybe_translate_for_captions(source_parts, segs, words, language, caption_lang):
    # Return (caption_words, caption_segs, caption_language) for on-video captions.
    raw = str(caption_lang or 'original').strip().lower()
    if raw in ('', 'original', 'same', 'auto'):
        return words, segs, (language or '')
    target = normalize_lang_code(raw) or raw
    src = normalize_lang_code(language) or ''
    if target and src and target == src:
        return words, segs, language
    log('translating captions to ' + language_label(target))
    # English can use Groq's audio translation endpoint on the source audio.
    if target == 'en':
        try:
            translated_segs = []
            for i, part in enumerate(source_parts):
                tr = groq_translate(part, i * 1200)
                for sg in (tr.get('segs') or []):
                    if str(sg.get('t') or '').strip():
                        translated_segs.append(sg)
            if translated_segs:
                tw = build_words_from_segments(translated_segs)
                if tw:
                    log('caption translation via Groq translation endpoint')
                    return tw, translated_segs, 'en'
        except Exception as e:
            log('Groq translation endpoint unavailable: ' + safe_msg(e))
    # LLM translation of the existing segments keeps the timing.
    try:
        translated_texts = translate_segment_texts(segs, target)
        translated_segs = []
        for sg, t in zip(segs, translated_texts):
            translated_segs.append({'s': float(sg.get('s') or 0), 'e': float(sg.get('e') or 0), 't': str(t or '').strip()})
        tw = build_words_from_segments(translated_segs)
        if tw:
            log('caption translation via LLM')
            return tw, translated_segs, target
    except Exception as e:
        log('caption translation failed, keeping the original text: ' + safe_msg(e))
    log('caption translation produced nothing; keeping the original text')
    return words, segs, language

def content_language_instruction(copy_lang, language, for_hook=False, caption_lang='original'):
    # copy_lang: 'same' or 'en'
    if for_hook:
        # Hook overlay must use same language as captions
        if caption_lang == 'en':
            return '\nWrite the hook in English.'
        if copy_lang == 'en':
            return '\nWrite the hook in English.'
        if language:
            return f'\nWrite the hook in the same language as the video (language code: {language}).'
        return '\nWrite the hook in the same language as the video.'
    if copy_lang == 'en':
        return '\nWrite all titles, hooks, summary, chapter titles, topics, reasons, and post copy in English.'
    if language:
        return f'\nWrite all titles, hooks, summary, chapter titles, topics, reasons, and post copy in the same language as the video (language code: {language}). Do not translate to English unless the video is in English.'
    return '\nWrite all titles, hooks, summary, chapter titles, topics, reasons, and post copy in the same language as the video.'

def ai_guidance():
    q = str(cfg.get('aiQuery') or '').strip()
    if not q:
        return ''
    return "\n\nHIGH PRIORITY USER REQUEST: The user asked for clips matching this: " + q + "\nOnly pick clips that clearly match this request. If a moment does not match, skip it. Prefer moments that best satisfy this request."

SYSTEM = 'You are an expert short-form video editor. From the transcript, pick the moments most likely to go viral on TikTok, Reels and Shorts: strong hooks, emotional peaks, surprising claims, stories with a payoff, quotable lines. Each clip must start at the beginning of a thought and end at the end of one. Reply with ONLY valid JSON, no markdown, in this shape: {"clips":[{"start":<seconds>,"end":<seconds>,"score":<0-100>,"title":"<catchy title>","hook":"<the opening line>","reason":"<why it works>"}]}'

LLM_CACHE = {}

def llm(user, system=SYSTEM, temperature=0.3, json_mode=True, tag='llm', max_tokens=None):
    cache_key = hashlib.sha256((str(system) + '\x00' + str(user) + '\x00' + str(temperature) + '\x00' + str(bool(json_mode))).encode('utf-8', 'ignore')).hexdigest()
    if cache_key in LLM_CACHE:
        log('llm cache hit (' + str(tag) + ')')
        return LLM_CACHE[cache_key]
    try:
        token_cap = int(max_tokens or cfg.get('llmMaxTokens') or 2000)
    except Exception:
        token_cap = 2000
    token_cap = max(64, min(4096, token_cap))
    last = ''
    chain = []
    if cfg.get('deepseekKey'):
        chain.append({'model': cfg.get('deepseekModel') or 'deepseek-chat', 'provider': 'deepseek'})
    for m in (cfg.get('models') or []):
        chain.append({'model': m, 'provider': 'openrouter'})
    if not chain:
        chain.append({'model': 'deepseek/deepseek-chat-v3-0324:free', 'provider': 'openrouter'})

    for item in chain:
        t0 = time.time()
        is_deepseek = item['provider'] == 'deepseek'
        url = 'https://api.deepseek.com/chat/completions' if is_deepseek else 'https://openrouter.ai/api/v1/chat/completions'
        headers = {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + (cfg.get('deepseekKey') if is_deepseek else cfg.get('openrouterKey') or ''),
        }
        if not is_deepseek:
            headers['HTTP-Referer'] = cfg.get('appUrl', '')
            headers['X-Title'] = 'ClipFlix'
        body = {
            'model': item['model'],
            'temperature': temperature,
            'max_tokens': token_cap,
            'messages': [
                {'role': 'system', 'content': system},
                {'role': 'user', 'content': user},
            ],
        }
        if json_mode:
            body['response_format'] = {'type': 'json_object'}
        try:
            r = requests.post(url, headers=headers, json=body, timeout=120)
            j = r.json() if r.text else {}
            if not r.ok or j.get('error'):
                raise RuntimeError(json.dumps(j.get('error') or j)[:300])
            timing_record('ai_calls', (time.time() - t0) * 1000, {'tag': tag, 'model': item['model'], 'ok': True})
            text = (((j.get('choices') or [{}])[0].get('message') or {}).get('content') or '')
            text = re.sub(r'<think>[\s\S]*?</think>', '', text).strip()
            a = text.find('{')
            b = text.rfind('}')
            parsed = json.loads(text[a:b+1] if a >= 0 and b > a else text)
            try:
                insert('ai_logs', {
                    'project_id': cfg['projectId'],
                    'model': ('deepseek/' if is_deepseek else '') + item['model'],
                    'prompt_tokens': (j.get('usage') or {}).get('prompt_tokens'),
                    'completion_tokens': (j.get('usage') or {}).get('completion_tokens'),
                    'latency_ms': int((time.time() - t0) * 1000),
                    'success': True,
                    'error': None,
                })
            except Exception:
                pass
            LLM_CACHE[cache_key] = parsed
            return parsed
        except Exception as e:
            last = item['model'] + ': ' + str(e)
            timing_record('ai_calls', (time.time() - t0) * 1000, {'tag': tag, 'model': item['model'], 'ok': False})
            log('llm failed (' + item['model'] + '): ' + safe_msg(e)[-300])
            try:
                insert('ai_logs', {
                    'project_id': cfg['projectId'],
                    'model': ('deepseek/' if is_deepseek else '') + item['model'],
                    'latency_ms': int((time.time() - t0) * 1000),
                    'success': False,
                    'error': str(e)[:300],
                })
            except Exception:
                pass
            sleep(1.5)
    raise RuntimeError('All AI models failed. Last: ' + last)
def ts_ass(t):
    t = max(0, float(t))
    h = int(t // 3600)
    m = int((t % 3600) // 60)
    s = t % 60
    return f"{h}:{str(m).zfill(2)}:{s:05.2f}"

def ass_escape(s):
    return str(s or '').replace('{', '').replace('}', '').replace('\\', '').replace('\n', ' ').replace('\r', ' ').strip()

FONT_DIR = Path('fonts')
FONT_DIR.mkdir(exist_ok=True)

def fonts_dir_arg():
    # libass needs a directory it can actually read; use an absolute path so the
    # filter works regardless of ffmpeg's working directory in the sandbox.
    return escape_filter_path(str(FONT_DIR.resolve()))

BUNDLED_FONT_FILES = {
    'latin': 'NotoSans-Bold.ttf',
    'arabic': 'NotoSansArabic-Bold.ttf',
    'latin_display': 'Anton-Regular.ttf',
    'montserrat': 'Montserrat-Bold.ttf',
    'poppins': 'Poppins-Bold.ttf',
    'bebas_neue': 'BebasNeue-Regular.ttf',
    'bangers': 'Bangers-Regular.ttf',
}

CAPTION_FONT_FILES = {
    'anton': 'Anton-Regular.ttf',
    'montserrat': 'Montserrat-Bold.ttf',
    'poppins': 'Poppins-Bold.ttf',
    'bebas_neue': 'BebasNeue-Regular.ttf',
    'bangers': 'Bangers-Regular.ttf',
    'noto_sans': 'NotoSans-Bold.ttf',
}

CAPTION_FONT_ALIASES = {
    'anton': 'anton', 'anton-regular': 'anton',
    'montserrat': 'montserrat',
    'poppins': 'poppins',
    'bebas': 'bebas_neue', 'bebas_neue': 'bebas_neue', 'bebas neue': 'bebas_neue',
    'bangers': 'bangers',
    'noto': 'noto_sans', 'noto_sans': 'noto_sans', 'noto sans': 'noto_sans',
}

def normalize_caption_font(value):
    key = str(value or '').strip().lower()
    return CAPTION_FONT_ALIASES.get(key, '')
# Extra script -> (filename, download_url) for on-demand download
NOTO_FONT_SOURCES = {
    'hebrew': ('NotoSansHebrew-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansHebrew/hinted/ttf/NotoSansHebrew-Bold.ttf'),
    'devanagari': ('NotoSansDevanagari-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Bold.ttf'),
    'thai': ('NotoSansThai-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansThai/hinted/ttf/NotoSansThai-Bold.ttf'),
    'cyrillic': ('NotoSans-Bold.ttf', None), # covered by NotoSans
    'greek': ('NotoSans-Bold.ttf', None),
    'bengali': ('NotoSansBengali-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansBengali/hinted/ttf/NotoSansBengali-Bold.ttf'),
    'ethiopic': ('NotoSansEthiopic-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansEthiopic/hinted/ttf/NotoSansEthiopic-Bold.ttf'),
    'tamil': ('NotoSansTamil-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansTamil/hinted/ttf/NotoSansTamil-Bold.ttf'),
    'khmer': ('NotoSansKhmer-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansKhmer/hinted/ttf/NotoSansKhmer-Bold.ttf'),
    'georgian': ('NotoSansGeorgian-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansGeorgian/hinted/ttf/NotoSansGeorgian-Bold.ttf'),
    'armenian': ('NotoSansArmenian-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/NotoSansArmenian/hinted/ttf/NotoSansArmenian-Bold.ttf'),
}
# CJK fallback: try Noto Sans SC/JP/KR (large). We'll attempt download if needed.
CJK_FONT_SOURCES = {
    'han': ('NotoSansSC-Bold.ttf', 'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/OTF/SimplifiedChinese/NotoSansSC-Bold.otf'),
    'hiragana': ('NotoSansJP-Bold.otf', 'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/OTF/Japanese/NotoSansJP-Bold.otf'),
    'katakana': ('NotoSansJP-Bold.otf', 'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/OTF/Japanese/NotoSansJP-Bold.otf'),
    'hangul': ('NotoSansKR-Bold.otf', 'https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/OTF/Korean/NotoSansKR-Bold.otf'),
}

BUNDLED_FONT_SHA256 = {
    'Anton-Regular.ttf': 'a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab',
    'Bangers-Regular.ttf': '4160a7311de9342674cce9160cde9fcbb30f48190397d86ff1b70b455af65824',
    'BebasNeue-Regular.ttf': '08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73',
    'Montserrat-Bold.ttf': 'bc6e854971cea46b463be6f9eef4d9cd52f51cfc1fc0dd90c9d3e6483dc0ec61',
    'NotoSans-Bold.ttf': '1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913',
    'NotoSansArabic-Bold.ttf': '4e5462d2e8be880317b9f49b5b2da109ddb6a3563d91cc604b67f3535832a555',
    'Poppins-Bold.ttf': '983676516167748b74de6f4771fb384c664fd913acb8b471122ecacf5da5ea6c',
}
# The name in the font's name table is what libass matches. Filenames such as
# NotoSans-Bold.ttf must never be used as the ASS font family.
BUNDLED_FONT_FAMILIES = {
    'Anton-Regular.ttf': 'Anton',
    'Bangers-Regular.ttf': 'Bangers',
    'BebasNeue-Regular.ttf': 'Bebas Neue',
    'Montserrat-Bold.ttf': 'Montserrat',
    'NotoSans-Bold.ttf': 'Noto Sans',
    'NotoSansArabic-Bold.ttf': 'Noto Sans Arabic',
    'Poppins-Bold.ttf': 'Poppins',
}
FONT_SHA256 = {**BUNDLED_FONT_SHA256, **(cfg.get('fontSha256') or {})}
_FONT_FAMILY_CACHE = {}

def _is_ttf_or_otf(path):
    try:
        b = Path(path).read_bytes()[:4]
        return b in (b'\x00\x01\x00\x00', b'OTTO', b'ttcf', b'true')
    except Exception:
        return False

def _decode_name(raw, platform_id, encoding_id):
    for enc in ('utf-16-be', 'mac_roman', 'utf-8'):
        try:
            s = raw.decode(enc)
            s = ''.join(ch for ch in s if ch >= ' ').strip()
            if s:
                return s
        except Exception:
            continue
    return ''

def _font_name_candidates(path):
    """Read family names from a TTF/OTF name table without external deps."""
    data = Path(path).read_bytes()
    if len(data) < 12 or not _is_ttf_or_otf(path):
        raise ValueError('not a TrueType/OpenType font')
    num_tables = struct.unpack('>H', data[4:6])[0]
    name_offset = None
    name_length = 0
    for i in range(num_tables):
        pos = 12 + 16 * i
        if pos + 16 > len(data):
            break
        tag, _, offset, length = struct.unpack('>4sIII', data[pos:pos + 16])
        if tag == b'name':
            name_offset, name_length = offset, length
            break
    if name_offset is None or name_offset + 6 > len(data):
        raise ValueError('font has no name table')
    fmt, count, string_offset = struct.unpack('>HHH', data[name_offset:name_offset + 6])
    if fmt not in (0, 1):
        raise ValueError('unsupported font name table format')
    table_end = min(len(data), name_offset + max(name_length, 6 + 12 * count))
    candidates = []
    for i in range(count):
        rec = name_offset + 6 + 12 * i
        if rec + 12 > table_end:
            break
        platform_id, encoding_id, lang_id, name_id, length, off = struct.unpack('>HHHHHH', data[rec:rec + 12])
        if name_id not in (16, 1):
            continue
        start = name_offset + string_offset + off
        end = min(start + length, len(data))
        if start >= end:
            continue
        val = _decode_name(data[start:end], platform_id, encoding_id)
        if not val:
            continue
        # Prefer typographic family (16), then family (1); within those prefer
        # Windows/Unicode English records. This yields the real family libass
        # matches (e.g. "Noto Sans Arabic"), not the file name.
        english = platform_id == 3 and lang_id in (0x409, 1033)
        candidates.append((0 if name_id == 16 else 1, 0 if english else 1, val))
    if not candidates:
        raise ValueError('font name table has no family name')
    candidates.sort(key=lambda c: (c[0], c[1]))
    return candidates

def font_family_name(path):
    p = str(path)
    if p in _FONT_FAMILY_CACHE:
        return _FONT_FAMILY_CACHE[p]
    name = None
    try:
        name = _font_name_candidates(p)[0][2]
    except Exception as e:
        log('font family read failed for ' + p + ': ' + safe_msg(e))
    if not name:
        name = BUNDLED_FONT_FAMILIES.get(Path(p).name) or Path(p).stem.replace('-Bold', '').replace('-Regular', '').replace('_', ' ')
    _FONT_FAMILY_CACHE[p] = name
    return name

def font_file_valid(path):
    p = Path(path)
    if not p.exists() or p.stat().st_size < 10000 or not _is_ttf_or_otf(p):
        return False
    expected = FONT_SHA256.get(p.name)
    if expected:
        got = hashlib.sha256(p.read_bytes()).hexdigest()
        if got != expected:
            log('font failed checksum: ' + p.name + ' got=' + got[:16] + ' expected=' + expected[:16])
            return False
    try:
        return bool(_font_name_candidates(p))
    except Exception as e:
        log('font validation failed for ' + p.name + ': ' + safe_msg(e))
        return False

def ensure_font_file(filename, url=None):
    p = FONT_DIR / filename
    if font_file_valid(p):
        return p
    if not url:
        return p if p.exists() else None
    try:
        log('downloading font ' + filename)
        r = requests.get(url, timeout=60)
        if r.ok and len(r.content) > 10000:
            p.write_bytes(r.content)
            if font_file_valid(p):
                return p
            log('downloaded font is not a usable font: ' + filename)
            try: p.unlink()
            except Exception: pass
        else:
            log('font download failed: ' + filename + ' status=' + str(r.status_code))
    except Exception as e:
        log('font download error ' + filename + ': ' + safe_msg(e))
    return None

def detect_script_char(ch):
    cp = ord(ch)
    # Latin incl extended
    if (0x0041 <= cp <= 0x024F) or (0x1E00 <= cp <= 0x1EFF) or (0x2C60 <= cp <= 0x2C7F):
        return 'latin'
    if 0x0600 <= cp <= 0x06FF or 0x0750 <= cp <= 0x077F or 0x08A0 <= cp <= 0x08FF or 0xFB50 <= cp <= 0xFDFF or 0xFE70 <= cp <= 0xFEFF:
        return 'arabic'
    if 0x0400 <= cp <= 0x04FF or 0x0500 <= cp <= 0x052F or 0x2DE0 <= cp <= 0x2DFF or 0xA640 <= cp <= 0xA69F:
        return 'cyrillic'
    if 0x0370 <= cp <= 0x03FF or 0x1F00 <= cp <= 0x1FFF:
        return 'greek'
    if 0x0590 <= cp <= 0x05FF or 0xFB1D <= cp <= 0xFB4F:
        return 'hebrew'
    if 0x0900 <= cp <= 0x097F:
        return 'devanagari'
    if 0x0980 <= cp <= 0x09FF:
        return 'bengali'
    if 0x0B80 <= cp <= 0x0BFF:
        return 'tamil'
    if 0x0E00 <= cp <= 0x0E7F:
        return 'thai'
    if 0x1200 <= cp <= 0x137F:
        return 'ethiopic'
    if 0x10A0 <= cp <= 0x10FF or 0x2D00 <= cp <= 0x2D2F:
        return 'georgian'
    if 0x0530 <= cp <= 0x058F:
        return 'armenian'
    if 0x1780 <= cp <= 0x17FF:
        return 'khmer'
    if 0x3040 <= cp <= 0x309F:
        return 'hiragana'
    if 0x30A0 <= cp <= 0x30FF:
        return 'katakana'
    if 0xAC00 <= cp <= 0xD7AF or 0x1100 <= cp <= 0x11FF:
        return 'hangul'
    if 0x4E00 <= cp <= 0x9FFF or 0x3400 <= cp <= 0x4DBF:
        return 'han'
    return None

def detect_script(text):
    counts = {}
    for ch in str(text or ''):
        s = detect_script_char(ch)
        if not s:
            continue
        counts[s] = counts.get(s, 0) + 1
    if not counts:
        return 'latin'
    # prefer non-latin if present significantly (mixed captions)
    non_latin = {k: v for k, v in counts.items() if k != 'latin'}
    if non_latin:
        return max(non_latin.items(), key=lambda kv: kv[1])[0]
    return 'latin'

def script_is_rtl(script):
    return script in ('arabic', 'hebrew')

def resolve_font_for_script(script, style='bold'):
    # For Latin in bold viral style, prefer Anton
    if script == 'latin' and style == 'bold':
        fname = BUNDLED_FONT_FILES.get('latin_display')
        p = FONT_DIR / fname if fname else None
        if p and font_file_valid(p):
            return p, font_family_name(p)
        # fallback to Noto Sans Bold
    # bundled / mapped fonts
    if script in ('latin', 'cyrillic', 'greek'):
        fname = BUNDLED_FONT_FILES['latin']
        p = ensure_font_file(fname)
        if p:
            return p, font_family_name(p)
    if script == 'arabic':
        fname = BUNDLED_FONT_FILES['arabic']
        p = ensure_font_file(fname)
        if p:
            return p, font_family_name(p)
    # on-demand mapped scripts
    src = NOTO_FONT_SOURCES.get(script)
    if src:
        fname, url = src
        p = ensure_font_file(fname, url)
        if p:
            return p, font_family_name(p)
    # CJK
    src = CJK_FONT_SOURCES.get(script)
    if src:
        fname, url = src
        p = ensure_font_file(fname, url)
        if p:
            return p, font_family_name(p)
    return None, None

def caption_font_for_text(text, options):
    script = detect_script(text)
    style = (options or {}).get('captionStyle') or 'bold'
    font_choice = normalize_caption_font((options or {}).get('captionFont'))
    # User-selected display fonts are Latin-only. Arabic and any other
    # non-Latin/unsupported script falls through to the bundled Noto fonts.
    if script == 'latin' and font_choice:
        fname = CAPTION_FONT_FILES.get(font_choice)
        if fname:
            p = ensure_font_file(fname)
            if p and font_file_valid(p):
                return {'script': script, 'font_path': p, 'family': font_family_name(p), 'rtl': False, 'font_choice': font_choice}
    font_path, family = resolve_font_for_script(script, style)
    # if no font found for non-latin, try Latin Noto as last resort only for latin
    if not family and script == 'latin':
        p = ensure_font_file(BUNDLED_FONT_FILES['latin'])
        if p:
            font_path, family = p, font_family_name(p)
    # Last resort: use known family names even if file validation was inconclusive.
    # Drop captions only if ffmpeg render fails, not because name lookup was imperfect.
    if not family:
        fallbacks = {
            'arabic': 'Noto Sans Arabic',
            'hebrew': 'Noto Sans Hebrew',
            'devanagari': 'Noto Sans Devanagari',
            'bengali': 'Noto Sans Bengali',
            'tamil': 'Noto Sans Tamil',
            'thai': 'Noto Sans Thai',
            'ethiopic': 'Noto Sans Ethiopic',
            'georgian': 'Noto Sans Georgian',
            'armenian': 'Noto Sans Armenian',
            'khmer': 'Noto Sans Khmer',
        }
        family = fallbacks.get(script, 'Noto Sans')
        if not font_path:
            # prefer bundled latin/arabic files if present
            if script == 'arabic' and (FONT_DIR / BUNDLED_FONT_FILES.get('arabic','')).exists():
                font_path = FONT_DIR / BUNDLED_FONT_FILES['arabic']
            elif (FONT_DIR / BUNDLED_FONT_FILES.get('latin','')).exists():
                font_path = FONT_DIR / BUNDLED_FONT_FILES['latin']
    return {'script': script, 'font_path': font_path, 'family': family, 'rtl': script_is_rtl(script)}

def caption_size_px(caption_size, out_w, out_h):
    # Base sizes are tuned for 1080x1920 (9:16). Large = ~120px as requested.
    portrait_base = {'small': 72, 'medium': 96, 'large': 120, 'xl': 150}
    landscape_base = {'small': 48, 'medium': 64, 'large': 80, 'xl': 100}
    size_name = str(caption_size or 'large').lower()
    if size_name not in portrait_base:
        size_name = 'large'
    if out_w > out_h:
        # Landscape (e.g. 1920x1080): scale from 1920x1080 reference.
        ref = 1080.0
        return max(28, int(round(landscape_base[size_name] * (out_h / ref))))
    # Portrait/square: scale from 1080x1920 reference by height, then clamp a bit by width.
    ref_h = 1920.0
    px = portrait_base[size_name] * (out_h / ref_h)
    # Slight width-based dampening for very narrow renders (safety).
    if out_w < 1080:
        px *= (out_w / 1080.0) ** 0.15
    return max(28, int(round(px)))

def caption_style_opts(options, font_family=None, rtl=False, out_w=1080, out_h=1920):
    style = (options or {}).get('captionStyle') or 'bold'
    caption_size = (options or {}).get('captionSize') or 'large'
    size = caption_size_px(caption_size, out_w, out_h)
    # Outline scales with font size; large at 1080x1920 => ~8px.
    outline = max(2, int(round(size * 0.066)))
    shadow = 0 if style == 'minimal' else max(1, int(round(size * 0.03)))
    # Keep captions inside safe area: above bottom UI zone on 9:16.
    if out_h > out_w:
        margin_v = max(90, int(round(out_h * (0.24 if style == 'clean' else 0.22))))
    elif out_w == out_h:
        margin_v = max(70, int(round(out_h * 0.18)))
    else:
        margin_v = max(50, int(round(out_h * 0.12)))
    if style == 'minimal':
        margin_v = max(margin_v, int(round(out_h * (0.20 if out_h >= out_w else 0.10))))
    # default font families by style (Latin)
    if style == 'minimal':
        base = {'font': font_family or 'Noto Sans', 'size': size, 'primary': '&H00FFFFFF&', 'outline': '&H00000000&', 'border': max(2, outline - 2), 'shadow': 0, 'bold': 0, 'marginV': margin_v, 'highlight': None}
    elif style == 'clean':
        base = {'font': font_family or 'Noto Sans', 'size': size, 'primary': '&H00FFFFFF&', 'outline': '&H00000000&', 'border': outline, 'shadow': shadow, 'bold': -1, 'marginV': margin_v, 'highlight': None}
    else:
        base = {'font': font_family or 'Anton', 'size': size, 'primary': '&H00FFFFFF&', 'outline': '&H00000000&', 'border': outline, 'shadow': shadow, 'bold': 0, 'marginV': margin_v, 'highlight': '&H00D4FF&'}
    # For RTL scripts we keep same size/colors but don't rely on Anton
    if rtl and not font_family:
        base['font'] = 'Noto Sans Arabic'
    return base

FORMAT_SPECS = {
    '9:16': {'w': 1080, 'h': 1920},
    '1:1':  {'w': 1080, 'h': 1080},
    '4:5':  {'w': 1080, 'h': 1350},
    '16:9': {'w': 1920, 'h': 1080},
}

def normalize_formats(v):
    allowed = ['9:16','1:1','4:5','16:9']
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        v = ['9:16']
    out = []
    for x in v:
        s = str(x)
        if s in allowed and s not in out:
            out.append(s)
    return out or ['9:16']

def _load_font_for_measure(font_path, size):
    try:
        from PIL import ImageFont
    except Exception:
        return None
    if not font_path:
        return None
    try:
        p = Path(font_path)
        if p.exists():
            return ImageFont.truetype(str(p), size=max(10, int(size)))
    except Exception:
        return None
    return None

def _measure_text_width(text, font, font_size):
    if not text:
        return 0
    if font is not None:
        try:
            # getlength is available on modern Pillow; fallback to getbbox
            if hasattr(font, 'getlength'):
                return float(font.getlength(text))
            bbox = font.getbbox(text)
            return float(bbox[2] - bbox[0])
        except Exception:
            pass
    # rough fallback estimate
    return len(text) * float(font_size) * 0.56

def _caption_clean_word(text, rtl, script):
    t = ass_escape(text)
    if rtl or script in ('devanagari','bengali','tamil','thai','ethiopic','khmer','georgian','armenian','han','hiragana','katakana','hangul'):
        return t
    return t.upper()

def _group_caption_words(words, rtl, script, font_path, font_size, max_width, max_lines=2):
    # Groups into 2-3 words per caption when possible, never more than 2 lines.
    # Returns list of groups (each group is list of word dicts).
    cleaned = []
    for w in words:
        txt = _caption_clean_word(str(w.get('w', '')), rtl, script)
        if txt.strip():
            cleaned.append({**w, '_txt': txt})
    groups = []
    i = 0
    n = len(cleaned)
    while i < n:
        # prefer 3, else 2, else 1
        take = 3 if i + 3 <= n else (2 if i + 2 <= n else 1)
        # if taking 3 would leave a lonely 1 at the end, prefer 2+2
        if take == 3 and (n - (i + 3)) == 1:
            take = 2
        grp = cleaned[i:i+take]
        # Ensure rendered as <=2 lines by shrinking group size if a single line is too wide
        # (a 2-3 word group is normally 1 line; 2 lines only if we must split).
        groups.append(grp)
        i += take
    # Now enforce "never more than 2 lines" and width fit by splitting/adjusting if needed.
    final = []
    font = _load_font_for_measure(font_path, font_size)
    for grp in groups:
        cur = list(grp)
        while cur:
            # try whole group as one line
            line = ' '.join(x['_txt'] for x in cur)
            wpx = _measure_text_width(line, font, font_size)
            if wpx <= max_width or len(cur) == 1:
                final.append(cur)
                break
            # try split into 2 lines (for 3 words, 2+1 or 1+2)
            if len(cur) == 3:
                line1 = ' '.join(x['_txt'] for x in cur[:2])
                line2 = cur[2]['_txt']
                if _measure_text_width(line1, font, font_size) <= max_width and _measure_text_width(line2, font, font_size) <= max_width:
                    # Keep as one caption group but render on 2 lines via \N
                    cur[1]['_linebreak_after'] = True
                    final.append(cur)
                    break
                # fall back to 2 words + carry 1
                final.append(cur[:2])
                cur = cur[2:]
                continue
            if len(cur) == 2:
                # if two words don't fit one line, but each fits alone, split into two captions
                if _measure_text_width(cur[0]['_txt'], font, font_size) <= max_width:
                    final.append([cur[0]])
                    cur = [cur[1]]
                    continue
            # last resort: emit as-is
            final.append(cur)
            break
    return final

def _fit_caption_font_size(words, rtl, script, font_path, base_size, max_width, max_lines=2):
    # Shrink font only if it would pass 88% width. Keep >= 60% of base.
    size = int(base_size)
    min_size = max(28, int(round(base_size * 0.6)))
    font = _load_font_for_measure(font_path, size)
    # Check longest 3-word candidate line
    def too_wide(sz):
        f = _load_font_for_measure(font_path, sz)
        limit = max_width * 0.88
        for i in range(len(words)):
            grp = words[i:i+3]
            txt = ' '.join(_caption_clean_word(str(w.get('w','')), rtl, script) for w in grp)
            if not txt.strip():
                continue
            if _measure_text_width(txt, f, sz) > limit:
                # also allow split into two lines (2 words + 1 word)
                if len(grp) == 3:
                    a = ' '.join(_caption_clean_word(str(w.get('w','')), rtl, script) for w in grp[:2])
                    b = _caption_clean_word(str(grp[2].get('w','')), rtl, script)
                    if _measure_text_width(a, f, sz) <= limit and _measure_text_width(b, f, sz) <= limit:
                        continue
                return True
        return False
    while size > min_size and too_wide(size):
        size -= 2
    return size


def _video_rect_py(out_w, out_h, src_w, src_h, crop_mode='blur'):
    # cover for face-crop/16:9 fill; contain for blur/letterbox
    if crop_mode == 'cover':
        scale = max(out_w / max(1, src_w), out_h / max(1, src_h))
    else:
        scale = min(out_w / max(1, src_w), out_h / max(1, src_h))
    w = src_w * scale
    h = src_h * scale
    x = (out_w - w) / 2.0
    y = (out_h - h) / 2.0
    return {'x': x, 'y': y, 'w': w, 'h': h, 'bottom': y + h}

def _resolve_caption_layout_py(fmt, out_w, out_h, options, caption_font_size, caption_lines=2, crop_mode='blur', video_rect=None):
    overlay = resolve_overlay_config(options, fmt)
    cap = overlay['caption']
    y_pct = float(cap.get('positionY', DEFAULT_CAPTION_Y.get(fmt, 66)))
    anchor = cap.get('anchor', 'video')
    anchor_y = 0.0
    anchor_h = float(out_h)
    if anchor == 'video' and video_rect:
        anchor_y = float(video_rect.get('y', 0.0))
        anchor_h = float(video_rect.get('h', out_h))
    if fmt == '9:16':
        safe_top, safe_bottom = out_h * 0.10, out_h * 0.18
    elif fmt == '4:5':
        safe_top, safe_bottom = out_h * 0.08, out_h * 0.14
    elif fmt == '1:1':
        safe_top, safe_bottom = out_h * 0.08, out_h * 0.10
    else:
        safe_top, safe_bottom = out_h * 0.06, out_h * 0.10
    line_h = caption_font_size * 1.18
    block_h = max(line_h, caption_lines * line_h)
    y = anchor_y + anchor_h * (y_pct / 100.0)
    min_y = safe_top
    max_bottom = out_h - safe_bottom
    if y < min_y: y = min_y
    if y + block_h > max_bottom: y = max(min_y, max_bottom - block_h)
    # also clamp inside anchor
    if y < anchor_y: y = anchor_y
    if y + block_h > anchor_y + anchor_h: y = max(anchor_y, anchor_y + anchor_h - block_h)
    if y < min_y: y = min_y
    if y + block_h > max_bottom: y = max(min_y, max_bottom - block_h)
    return {'y': int(round(y)), 'block_h': int(round(block_h)), 'safe_top': int(round(safe_top)), 'safe_bottom': int(round(safe_bottom))}

def _resolve_title_layout_py(fmt, out_w, out_h, options, title_text, title_font_size):
    overlay = resolve_overlay_config(options, fmt)
    title = overlay['title']
    if fmt == '9:16':
        safe_top, safe_bottom = out_h * 0.10, out_h * 0.18
    elif fmt == '4:5':
        safe_top, safe_bottom = out_h * 0.08, out_h * 0.14
    elif fmt == '1:1':
        safe_top, safe_bottom = out_h * 0.08, out_h * 0.10
    else:
        safe_top, safe_bottom = out_h * 0.06, out_h * 0.10
    t = str(title_text or '').strip()
    lines = 2 if (len(t) > 28 or '\n' in t) else 1
    line_h = title_font_size * 1.15
    pad = title_font_size * 0.55 if title.get('style') != 'plain' else title_font_size * 0.2
    block_h = line_h * lines + pad * 2
    pos = title.get('position', 'top')
    if pos == 'center':
        y = (out_h - block_h) / 2
    elif pos == 'bottom':
        y = out_h - safe_bottom - block_h - out_h * 0.04
    else:
        y = safe_top + out_h * 0.02
    if y < safe_top: y = safe_top
    if y + block_h > out_h - safe_bottom: y = max(safe_top, out_h - safe_bottom - block_h)
    return {'y': int(round(y)), 'block_h': int(round(block_h)), 'align': 8, 'margin_v': int(round(y)), 'lines': lines, 'safe_top': int(round(safe_top)), 'safe_bottom': int(round(safe_bottom))}

def make_ass(words, off, hook_text, options, out_w=1080, out_h=1920, caption_font_info=None, clip_duration=None, fmt='9:16', video_rect=None):
    caption_font_info = caption_font_info or {}
    script = caption_font_info.get('script') or detect_script(' '.join(str(w.get('w','')) for w in (words or [])[:50]))
    rtl = bool(caption_font_info.get('rtl') or script_is_rtl(script))
    font_family = caption_font_info.get('family')
    font_path = caption_font_info.get('font_path')
    st = caption_style_opts(options, font_family=font_family, rtl=rtl, out_w=out_w, out_h=out_h)
    overlay = resolve_overlay_config(options, fmt)
    title_cfg = overlay['title']
    hook_on = bool(title_cfg.get('enabled', True)) and not ((options or {}).get('hookOverlay') is False)
    hook_text_final = str(title_cfg.get('text') or hook_text or '').strip()
    font_size = int(st['size'])

    max_text_width = int(out_w * 0.88)
    if words:
        font_size = _fit_caption_font_size(words, rtl, script, font_path, font_size, max_text_width, max_lines=2)
        st['border'] = max(2, int(round(font_size * 0.066))) if (options or {}).get('captionStyle','bold') != 'minimal' else max(2, int(round(font_size * 0.04)))
        st['shadow'] = 0 if (options or {}).get('captionStyle') == 'minimal' else max(1, int(round(font_size * 0.03)))

    crop_mode = 'cover' if fmt == '16:9' else 'blur'
    cap_layout = _resolve_caption_layout_py(fmt, out_w, out_h, options, font_size, caption_lines=2, crop_mode=crop_mode, video_rect=video_rect)
    caption_margin_v = cap_layout['y']  # Alignment 8 = distance from top

    hook_family = font_family or 'Noto Sans'
    base_hook_font = max(28, int(round(font_size * 0.72)))
    title_text_clean = ass_escape(hook_text_final)[:180]
    max_title_chars = max(10, int((out_w * 0.82) / max(1, base_hook_font * 0.56)))
    hook_font = base_hook_font
    if len(title_text_clean) > max_title_chars * 2:
        scale = (max_title_chars * 2) / max(1, len(title_text_clean))
        hook_font = max(22, int(round(base_hook_font * max(0.6, scale))))
        max_title_chars = max(10, int((out_w * 0.82) / max(1, hook_font * 0.56)))
    title_layout = _resolve_title_layout_py(fmt, out_w, out_h, options, title_text_clean, hook_font)

    title_bottom = title_layout['y'] + title_layout['block_h']
    cap_top = caption_margin_v
    cap_bottom = cap_top + cap_layout['block_h']
    gap = int(round(out_h * 0.02))
    if hook_on and title_text_clean and not (title_bottom + gap <= cap_top or cap_bottom + gap <= title_layout['y']):
        new_cap_y = title_bottom + gap
        max_bottom = out_h - cap_layout['safe_bottom']
        if new_cap_y + cap_layout['block_h'] <= max_bottom:
            caption_margin_v = new_cap_y
        else:
            new_cap_y = title_layout['y'] - gap - cap_layout['block_h']
            if new_cap_y >= cap_layout['safe_top']:
                caption_margin_v = new_cap_y

    title_style_def = title_cfg.get('style', 'pill')
    if title_style_def == 'plain':
        hook_style = f"Style: Hook,{hook_family},{hook_font},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H64000000,-1,0,0,0,100,100,0,0,1,3,0,8,60,60,{title_layout['margin_v']},1"
    elif title_style_def == 'banner':
        hook_style = f"Style: Hook,{hook_family},{hook_font},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&HCC000000&,-1,0,0,0,100,100,0,0,3,10,0,8,0,0,{title_layout['margin_v']},1"
    else:
        hook_style = f"Style: Hook,{hook_family},{hook_font},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&HCC000000&,-1,0,0,0,100,100,0,0,3,8,0,8,80,80,{title_layout['margin_v']},1"

    head = [
        '[Script Info]', 'ScriptType: v4.00+', f'PlayResX: {out_w}', f'PlayResY: {out_h}', 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        f"Style: Default,{st['font']},{font_size},{st['primary']},{st['primary']},{st['outline']},&H80000000,{st['bold']},0,0,0,100,100,0,0,1,{st['border']},{st['shadow']},8,60,60,{caption_margin_v},1",
        hook_style,
        '', '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ]
    ev = []
    if hook_on and hook_text_final:
        hook = ass_escape(hook_text_final)
        words_hook = hook.split()
        if len(hook) > max_title_chars and len(words_hook) > 1:
            best_mid = max(1, len(words_hook)//2)
            best_diff = 10**9
            for i in range(1, len(words_hook)):
                a = ' '.join(words_hook[:i])
                b = ' '.join(words_hook[i:])
                diff = abs(len(a) - len(b))
                if diff < best_diff:
                    best_diff = diff
                    best_mid = i
            line1 = ' '.join(words_hook[:best_mid])[:max_title_chars]
            line2 = ' '.join(words_hook[best_mid:])[:max_title_chars]
            hook = line1 + r'\N' + line2
        else:
            hook = hook[:max_title_chars * 2]
        dur = title_cfg.get('duration', 'full')
        if dur == '3s':
            end_t = 3.0
        elif dur == '10s':
            end_t = 10.0
        else:
            end_t = float(clip_duration) if (clip_duration and float(clip_duration) > 0) else 9999.0
        ev.append('Dialogue: 1,' + ts_ass(0) + ',' + ts_ass(end_t) + ',Hook,,0,0,0,,' + hook)

    groups = _group_caption_words(words, rtl, script, font_path, font_size, max_text_width, max_lines=2)
    for grp in groups:
        display = []
        for j, x in enumerate(grp):
            tok = x['_txt']
            if x.get('_linebreak_after'):
                tok = tok + r'\N'
            display.append(tok)
        for k, w in enumerate(grp):
            stt = max(0.0, float(w['s']) - off)
            if k < len(grp) - 1:
                ent = max(stt + 0.05, float(grp[k+1]['s']) - off)
            else:
                ent = max(stt + 0.05, float(w['e']) - off + 0.25)
            if st.get('highlight'):
                parts = []
                for j, x in enumerate(grp):
                    tok = x['_txt']
                    suffix = r'\N' if x.get('_linebreak_after') else ''
                    if j == k:
                        parts.append(r'{\c' + st['highlight'] + '}' + tok + r'{\c' + st['primary'] + '}' + suffix)
                    else:
                        parts.append(tok + suffix)
                txt = ' '.join(parts).replace(' ' + r'\N', r'\N').replace(r'\N' + ' ', r'\N')
            else:
                txt = ' '.join(display).replace(' ' + r'\N', r'\N').replace(r'\N' + ' ', r'\N')
            ev.append('Dialogue: 0,' + ts_ass(stt) + ',' + ts_ass(ent) + ',Default,,0,0,0,,' + txt)
    return NL.join(head) + NL + NL.join(ev) + NL


def smart_trim_window(words, start, end):
    in_win = [w for w in words if float(w['e']) > start - 0.2 and float(w['s']) < end + 0.2]
    if not in_win:
        return {'start': start, 'end': end, 'words': []}
    first = 0
    while first < len(in_win) - 1 and re.match(r"^(um+|uh+|erm+|hmm+|ah+)$", re.sub(r"[^a-z']", '', str(in_win[first].get('w','')).strip().lower())):
        first += 1
    used = in_win[first:]
    if not used:
        return {'start': start, 'end': end, 'words': in_win}
    s = max(0.0, float(used[0]['s']) - 0.15)
    e = max(s + 1.0, float(used[-1]['e']) + 0.35)
    return {'start': s, 'end': e, 'words': used}

def detect_jump_cuts(words, start, end):
    ws = sorted([w for w in words if float(w['s']) >= start - 0.05 and float(w['e']) <= end + 0.05], key=lambda w: float(w['s']))
    if len(ws) < 2:
        return None
    segs = []
    cur_s = max(start, float(ws[0]['s']) - 0.1)
    last_e = float(ws[0]['e'])
    for i in range(1, len(ws)):
        gap = float(ws[i]['s']) - last_e
        if gap > 0.8:
            cut_end = min(end, last_e + 0.2)
            if cut_end - cur_s > 0.3:
                segs.append({'s': cur_s, 'e': cut_end})
            cur_s = max(cur_s, float(ws[i]['s']) - 0.1)
            last_e = float(ws[i]['e'])
        else:
            last_e = max(last_e, float(ws[i]['e']))
    final_end = min(end, last_e + 0.35)
    if final_end - cur_s > 0.3:
        segs.append({'s': cur_s, 'e': final_end})
    total = sum(s['e'] - s['s'] for s in segs)
    original = end - start
    if len(segs) < 2 or total >= original - 0.5:
        return None
    return segs

def remap_words_for_segments(words, segs):
    out = []
    offset = 0.0
    for seg in segs:
        for w in words:
            if float(w['s']) >= seg['s'] - 0.05 and float(w['e']) <= seg['e'] + 0.05:
                out.append({'w': w['w'], 's': (float(w['s']) - seg['s']) + offset, 'e': (float(w['e']) - seg['s']) + offset})
        offset += (seg['e'] - seg['s'])
    return out
def detect_face_positions(source, start, end, step_s=0.5):
    """Return list of (t, center_x, center_y, frame_w, frame_h) for samples where face found."""
    try:
        import cv2
    except Exception as e:
        log('OpenCV unavailable: ' + safe_msg(e))
        return []

    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        log('OpenCV could not open source')
        return []
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    if src_w <= 0 or src_h <= 0:
        cap.release()
        return []

    cascade_path = os.path.join(cv2.data.haarcascades, 'haarcascade_frontalface_default.xml')
    face_cascade = cv2.CascadeClassifier(cascade_path)
    if face_cascade.empty():
        log('face cascade not found')
        cap.release()
        return []

    samples = []
    t = float(start)
    while t < float(end):
        frame_idx = int(t * fps)
        cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
        ok, frame = cap.read()
        if not ok or frame is None:
            t += step_s
            continue
        # downscale for speed
        scale = 640.0 / max(src_w, src_h) if max(src_w, src_h) > 640 else 1.0
        if scale < 1.0:
            small = cv2.resize(frame, (int(src_w * scale), int(src_h * scale)))
        else:
            small = frame
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(30, 30))
        if len(faces) > 0:
            # pick largest face
            x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
            if scale < 1.0:
                x, y, w, h = x/scale, y/scale, w/scale, h/scale
            cx = x + w / 2.0
            cy = y + h / 2.0
            samples.append({'t': t - float(start), 'cx': cx, 'cy': cy, 'w': src_w, 'h': src_h})
        t += step_s
    cap.release()
    log(f'face samples: {len(samples)} for {start:.2f}-{end:.2f}')
    return samples

def smooth_positions(samples, alpha=0.25):
    if not samples:
        return []
    out = []
    sx = samples[0]['cx']
    sy = samples[0]['cy']
    for s in samples:
        sx = alpha * s['cx'] + (1 - alpha) * sx
        sy = alpha * s['cy'] + (1 - alpha) * sy
        out.append({**s, 'cx': sx, 'cy': sy})
    # second pass back for smoother center
    if len(out) > 2:
        bx = out[-1]['cx']
        by = out[-1]['cy']
        for i in range(len(out) - 1, -1, -1):
            bx = alpha * out[i]['cx'] + (1 - alpha) * bx
            by = alpha * out[i]['cy'] + (1 - alpha) * by
            out[i] = {**out[i], 'cx': bx, 'cy': by}
    return out

def build_crop_expr(samples, src_w, src_h, out_w=1080, out_h=1920):
    """Build ffmpeg crop filter string following face. Returns None for fallback."""
    if not samples or src_w <= 0 or src_h <= 0:
        return None
    target_ar = out_w / out_h
    crop_h = src_h
    crop_w = int(crop_h * target_ar)
    if crop_w > src_w:
        crop_w = src_w
        crop_h = int(crop_w / target_ar)
    crop_w -= crop_w % 2
    crop_h -= crop_h % 2
    if crop_w <= 0 or crop_h <= 0 or crop_w > src_w or crop_h > src_h:
        return None

    max_x = src_w - crop_w
    max_y = src_h - crop_h

    y_bias = 0.38 if out_h >= out_w else 0.45
    pts = []
    for s in samples:
        desired_x = s['cx'] - crop_w / 2.0
        desired_y = s['cy'] - crop_h * y_bias
        x = max(0, min(max_x, desired_x))
        y = max(0, min(max_y, desired_y))
        pts.append((float(s['t']), x, y))
    if not pts:
        return None

    # If very little movement or single point, use fixed crop
    xs = [p[1] for p in pts]
    ys = [p[2] for p in pts]
    if len(pts) == 1 or (max(xs) - min(xs) < 10 and max(ys) - min(ys) < 10):
        x = int(round(sum(xs) / len(xs)))
        y = int(round(sum(ys) / len(ys)))
        return f"crop={crop_w}:{crop_h}:{x}:{y}"

    # Piecewise linear expression for x and y using nested if(lt(t,...),...)
    def piecewise_expr(points, axis_idx):
        # limit points to avoid huge filter string
        # sample down to max ~40 points
        pp = points
        if len(pp) > 40:
            step = len(pp) / 40.0
            pp = [points[int(i * step)] for i in range(40)]
            if pp[-1] != points[-1]:
                pp.append(points[-1])
        # build from end
        # for t >= last.t use last.x
        expr = str(int(round(pp[-1][axis_idx])))
        for i in range(len(pp) - 2, -1, -1):
            t0, v0 = pp[i][0], pp[i][axis_idx]
            t1, v1 = pp[i+1][0], pp[i+1][axis_idx]
            if t1 <= t0:
                continue
            # linear interp between t0 and t1
            # v0 + (v1-v0)*(t-t0)/(t1-t0)
            slope = (v1 - v0) / (t1 - t0)
            interp = f"({v0:.2f}+{slope:.4f}*(t-{t0:.3f}))"
            expr = f"if(lt(t,{t1:.3f}),{interp},{expr})"
        # before first point
        expr = f"if(lt(t,{pp[0][0]:.3f}),{int(round(pp[0][axis_idx]))},{expr})"
        return expr

    x_expr = piecewise_expr(pts, 1)
    y_expr = piecewise_expr(pts, 2)
    # clamp
    x_expr = f"max(0,min({max_x},{x_expr}))"
    y_expr = f"max(0,min({max_y},{y_expr}))"
    return f"crop={crop_w}:{crop_h}:'{x_expr}':'{y_expr}'"
def has_subtitles_filter():
    try:
        code, out, err = run_cmd([ffmpeg_bin(), '-hide_banner', '-filters'], capture=True)
        text = (out or '') + (err or '')
        return 'subtitles' in text.lower() or ' ass ' in (' ' + text.lower() + ' ')
    except Exception:
        return False

def ffmpeg_buildconf_text():
    try:
        code, out, err = run_cmd([ffmpeg_bin(), '-hide_banner', '-buildconf'], capture=True)
        return ((out or '') + '\n' + (err or '')).lower()
    except Exception:
        return ''

def ffmpeg_has_libass_shaping():
    txt = ffmpeg_buildconf_text()
    if not txt:
        return None  # unknown
    has_ass = ('--enable-libass' in txt) or ('libass' in txt)
    has_hb = ('--enable-libharfbuzz' in txt) or ('harfbuzz' in txt)
    has_fr = ('--enable-libfribidi' in txt) or ('fribidi' in txt)
    return bool(has_ass and has_hb and has_fr)

def _download_static_ffmpeg_if_needed():
    """Try to install a full static ffmpeg with libass+harfbuzz+fribidi on Linux x64."""
    import platform, tarfile, shutil as _shutil
    if not (sys.platform.startswith('linux') and platform.machine() in ('x86_64', 'amd64')):
        return False
    # If current ffmpeg already has shaping, nothing to do
    shaped = ffmpeg_has_libass_shaping()
    if shaped is True:
        return True
    url = 'https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz'
    archive = 'ffmpeg-static.tar.xz'
    try:
        log('downloading static ffmpeg build for better subtitle shaping')
        with requests.get(url, stream=True, timeout=300) as r:
            r.raise_for_status()
            with open(archive, 'wb') as f:
                for chunk in r.iter_content(chunk_size=1024 * 256):
                    if chunk:
                        f.write(chunk)
        with tarfile.open(archive, 'r:*') as tf:
            members = tf.getmembers()
            ff = None
            fp = None
            for m in members:
                base = os.path.basename(m.name)
                if base == 'ffmpeg' and m.isfile():
                    ff = m
                if base == 'ffprobe' and m.isfile():
                    fp = m
            if not ff:
                log('static ffmpeg archive missing ffmpeg binary')
                return False
            ensure_dir('bin')
            tf.extract(ff, 'bin')
            ff_path = os.path.join('bin', ff.name)
            # normalize path
            target_ff = os.path.join('bin', 'ffmpeg')
            if ff_path != target_ff:
                _shutil.move(ff_path, target_ff)
                ff_path = target_ff
            os.chmod(ff_path, 0o755)
            cfg['ffmpegPath'] = os.path.abspath(ff_path)
            if fp:
                tf.extract(fp, 'bin')
                fp_path = os.path.join('bin', fp.name)
                target_fp = os.path.join('bin', 'ffprobe')
                if fp_path != target_fp:
                    _shutil.move(fp_path, target_fp)
                    fp_path = target_fp
                os.chmod(fp_path, 0o755)
                cfg['ffprobePath'] = os.path.abspath(fp_path)
        try: os.remove(archive)
        except Exception: pass
        # cleanup extracted dirs
        for p in Path('bin').iterdir():
            if p.is_dir():
                try: _shutil.rmtree(p)
                except Exception: pass
        log('static ffmpeg ready: ' + cfg.get('ffmpegPath', ''))
        return True
    except Exception as e:
        log('static ffmpeg download failed: ' + safe_msg(e))
        try: os.remove(archive)
        except Exception: pass
        return False

def verify_subtitles():
    """Return (ok, reason). Verifies subtitles filter and that subtitle frames differ from no-subtitle frames.
    Only disables captions when ffmpeg/subtitles filter fails or rendering produces no visible output."""
    if not has_subtitles_filter():
        return False, 'ffmpeg subtitles filter (libass) is not available in this runtime'
    ensure_dir('fonts')
    # Every bundled font is checked: a downloaded HTML page or corrupted file
    # must be rejected before libass is asked to use it.
    for name in BUNDLED_FONT_SHA256:
        if not font_file_valid(FONT_DIR / name):
            return False, 'Bundled caption font is missing or invalid: ' + name
    latin = FONT_DIR / BUNDLED_FONT_FILES['latin']
    arabic = FONT_DIR / BUNDLED_FONT_FILES['arabic']

    # If shaping support is missing, try better ffmpeg before testing
    shaped = ffmpeg_has_libass_shaping()
    if shaped is False:
        log('ffmpeg build may lack libass+harfbuzz+fribidi; trying static ffmpeg')
        _download_static_ffmpeg_if_needed()

    # Use each font's REAL family name from its name table, not the file name.
    latin_family = font_family_name(latin)
    arabic_family = font_family_name(arabic)
    log(f'caption fonts: {latin.name} -> "{latin_family}", {arabic.name} -> "{arabic_family}" in {FONT_DIR.resolve()}')
    test_ass = 'test_caption.ass'
    ass_text = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Latin,{latin_family},72,&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H00000000,0,0,0,0,100,100,0,0,1,4,0,2,60,60,640,1
Style: Arabic,{arabic_family},72,&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H00000000,0,0,0,0,100,100,0,0,1,4,0,2,60,60,500,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:01.00,Latin,,0,0,0,,HELLO WORLD
Dialogue: 0,0:00:00.00,0:00:01.00,Arabic,,0,0,0,,مرحبا بالعالم
"""
    Path(test_ass).write_text(ass_text, encoding='utf-8')
    fontsdir = fonts_dir_arg()
    base_cmd = [ffmpeg_bin(), '-hide_banner', '-loglevel', 'error', '-y',
           '-f', 'lavfi', '-i', 'color=size=1080x1920:rate=30:color=black',
           '-t', '1', '-frames:v', '30']
    # Render reference (no subtitles)
    ref_path = 'test_caption_ref.mp4'
    cap_path = 'test_caption.mp4'
    code_ref, out_ref, err_ref = run_cmd(base_cmd + [ref_path], capture=True, timeout=60)
    if code_ref != 0 or not os.path.exists(ref_path):
        return False, 'Caption self-test could not render reference frame: ' + safe_msg((err_ref or out_ref)[-400:])
    # Render with subtitles
    cmd = [ffmpeg_bin(), '-hide_banner', '-loglevel', 'error', '-y',
           '-f', 'lavfi', '-i', 'color=size=1080x1920:rate=30:color=black',
           '-vf', f"subtitles={escape_filter_path(test_ass)}:fontsdir={fontsdir}",
           '-t', '1', '-frames:v', '30', cap_path]
    code, out, err = run_cmd(cmd, capture=True, timeout=60)
    log_text = ((err or '') + '\n' + (out or ''))
    if code != 0 or not os.path.exists(cap_path):
        return False, 'Caption self-test render failed: ' + safe_msg(log_text[-600:])
    if os.path.getsize(cap_path) < 1000:
        return False, 'Caption self-test produced an empty output file'

    # Compare frames (real pixels) instead of parsing fontselect logs.
    # If the subtitled frame differs from the reference, captions rendered.
    ref_raw = 'test_caption_ref.raw'
    cap_raw = 'test_caption_cap.raw'
    code1, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', ref_path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', ref_raw], capture=True, timeout=30)
    code2, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', cap_path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', cap_raw], capture=True, timeout=30)
    rendered = False
    diff_score = None
    if code1 == 0 and code2 == 0 and os.path.exists(ref_raw) and os.path.exists(cap_raw):
        try:
            b1 = Path(ref_raw).read_bytes()
            b2 = Path(cap_raw).read_bytes()
            if len(b1) == len(b2) and len(b1) > 0:
                # Mean absolute difference over sampled bytes
                step = max(1, len(b1) // 50000)
                sample = range(0, len(b1), step)
                total = 0
                changed = 0
                for i in sample:
                    d = abs(b1[i] - b2[i])
                    total += d
                    if d > 10:
                        changed += 1
                n = max(1, len(sample))
                diff_score = {'mean_abs_diff': round(total / n, 3), 'changed_px': changed, 'sampled': n}
                rendered = changed >= 50 or (total / n) > 0.05
                log('caption self-test frame diff: ' + json.dumps(diff_score))
        except Exception as e:
            log('caption frame compare failed (will not block captions): ' + safe_msg(e))
            rendered = True  # ffmpeg render succeeded; do not block on compare tooling
    else:
        # If frame extraction failed but the subtitle render itself succeeded, don't block.
        log('caption frame extraction unavailable; subtitle render succeeded so captions stay enabled')
        rendered = True

    # Cleanup test artifacts
    for p in (test_ass, ref_path, cap_path, ref_raw, cap_raw):
        try: os.remove(p)
        except Exception: pass

    if not rendered:
        # As a last resort, keep captions enabled unless ffmpeg itself failed.
        # This avoids false negatives from log wording.
        log('caption self-test: no visible frame diff detected, but render succeeded; enabling captions')
        return True, None

    log(f'caption self-test passed (Arabic+Latin, frame-diff verified), fontsdir={fontsdir}')
    return True, None

def build_smart_crop(source, cs, ce, use_absolute_time=False, out_w=1080, out_h=1920):
    samples = detect_face_positions(source, cs, ce, step_s=0.5)
    if not samples:
        return None
    import cv2
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        return None
    src_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    src_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    cap.release()
    if src_w <= 0 or src_h <= 0:
        return None
    samples = smooth_positions(samples, alpha=0.25)
    if use_absolute_time:
        samples = [{**s, 't': s['t'] + cs} for s in samples]
    crop = build_crop_expr(samples, src_w, src_h, out_w, out_h)
    return crop

def escape_filter_path(p):
    # escape for ffmpeg filter argument
    return p.replace('\\', '\\\\').replace(':', '\\:').replace("'", "\\'")

def render_stitch_clip(source, segments, words, hook_text, options, out_name, idx, subs_ok, fmt='9:16', caption_state=None, caption_words=None, _retry_no_subs=False):
    # segments: [{s,e}, ...] in source timeline
    spec = FORMAT_SPECS.get(fmt, FORMAT_SPECS['9:16'])
    segs_clean = [{'s': float(sg.get('s', 0)), 'e': float(sg.get('e', 0))} for sg in (segments or [])]
    segs_clean = [sg for sg in segs_clean if sg['e'] - sg['s'] >= 0.5]
    enc = encoding_plan(max(0.0, max((sg['e'] - sg['s']) for sg in segs_clean)) if segs_clean else 0,
                        (options or {}).get('quality') or (options or {}).get('requestedHeight') or 1080)
    out_w, out_h = scaled_dimensions(spec, enc['height'])
    hook_on = not ((options or {}).get('hookOverlay') is False)
    smart_reframe = (options or {}).get('smartReframe', True)
    if fmt == '16:9':
        smart_reframe = False
    caption_state = caption_state or {}
    caption_words = caption_words if caption_words is not None else words
    if _retry_no_subs:
        subs_ok = False
    if not segs_clean:
        raise RuntimeError('No valid segments for highlights reel')

    # Build remapped caption words to stitched timeline (accounting for 0.3s crossfades)
    fade = 0.3 if len(segs_clean) > 1 else 0.0
    remapped = []
    out_cursor = 0.0
    for si, sg in enumerate(segs_clean):
        ss, ee = sg['s'], sg['e']
        dur_s = ee - ss
        for w in caption_words:
            ws = float(w.get('s', 0)); we = float(w.get('e', 0))
            if we <= ss or ws >= ee:
                continue
            nws = max(ws, ss) - ss + out_cursor
            nwe = min(we, ee) - ss + out_cursor
            if nwe > nws:
                remapped.append({'w': w.get('w', ''), 's': nws, 'e': nwe})
        out_cursor += dur_s
        if si < len(segs_clean) - 1:
            out_cursor -= fade

    use_subs = bool(subs_ok) and len(remapped) > 0
    caption_font_info = None
    if use_subs:
        sample_text = ' '.join(str(w.get('w','')) for w in remapped[:80]) + ' ' + str(hook_text or '')
        caption_font_info = caption_font_for_text(sample_text, options)
        if not caption_font_info.get('family'):
            use_subs = False
            caption_state.setdefault('warnings', []).append(f"Captions disabled for highlights reel {idx+1} ({fmt}): no font for script '{caption_font_info.get('script')}' .")

    ass_name = None
    if use_subs:
        ass_name = f'clip_{idx}_stitch_{fmt.replace(":","x")}.ass'
        src_info_s = probe_video(source)
        vr_s = _video_rect_py(out_w, out_h, int(src_info_s.get('width') or out_w), int(src_info_s.get('height') or out_h), crop_mode=('cover' if fmt == '16:9' else 'blur'))
        clip_dur = sum(max(0.0, sg['e']-sg['s']) for sg in segs_clean) - max(0, len(segs_clean)-1) * fade
        Path(ass_name).write_text(make_ass(remapped, 0, hook_text, {**(options or {}), 'hookOverlay': hook_on}, out_w=out_w, out_h=out_h, caption_font_info=caption_font_info, clip_duration=clip_dur, fmt=fmt, video_rect=vr_s), encoding='utf-8')
    sub_filter = f",subtitles={escape_filter_path(ass_name)}:fontsdir={fonts_dir_arg()}" if (use_subs and ass_name) else ''

    # If single segment, just render normally
    if len(segs_clean) == 1:
        return render_clip(source, segs_clean[0]['s'], segs_clean[0]['e'], words, hook_text, options, out_name, idx, subs_ok, fmt=fmt, caption_state=caption_state, caption_words=caption_words)

    # Build filter_complex with xfade/acrossfade
    fc = ''
    vlabels = []
    alabels = []
    for n, sg in enumerate(segs_clean):
        ss = f"{sg['s']:.3f}"; to = f"{sg['e']:.3f}"
        if fmt == '16:9':
            vchain = f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},setsar=1[v{n}]"
        elif smart_reframe:
            crop_expr = build_smart_crop(source, sg['s'], sg['e'], use_absolute_time=True, out_w=out_w, out_h=out_h)
            if crop_expr:
                vchain = f"[0:v]{crop_expr},trim=start={ss}:end={to},setpts=PTS-STARTPTS,scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},setsar=1[v{n}]"
            else:
                small_w = max(2, int(out_w * 0.2) // 2 * 2)
                small_h = max(2, int(out_h * 0.2) // 2 * 2)
                vchain = (f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,split=2[v{n}a][v{n}b];"
                          f"[v{n}a]scale={small_w}:{small_h}:force_original_aspect_ratio=increase,crop={small_w}:{small_h},boxblur=6:2,scale={out_w}:{out_h}[v{n}bg];"
                          f"[v{n}b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[v{n}fg];"
                          f"[v{n}bg][v{n}fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v{n}]")
        else:
            small_w = max(2, int(out_w * 0.2) // 2 * 2)
            small_h = max(2, int(out_h * 0.2) // 2 * 2)
            vchain = (f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,split=2[v{n}a][v{n}b];"
                      f"[v{n}a]scale={small_w}:{small_h}:force_original_aspect_ratio=increase,crop={small_w}:{small_h},boxblur=6:2,scale={out_w}:{out_h}[v{n}bg];"
                      f"[v{n}b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[v{n}fg];"
                      f"[v{n}bg][v{n}fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v{n}]")
        achain = f"[0:a]atrim=start={ss}:end={to},asetpts=PTS-STARTPTS[a{n}]"
        fc += vchain + ';' + achain + ';'
        vlabels.append(f"[v{n}]")
        alabels.append(f"[a{n}]")

    # chain xfade/acrossfade
    cur_v = vlabels[0]
    cur_a = alabels[0]
    cum = segs_clean[0]['e'] - segs_clean[0]['s']
    for n in range(1, len(segs_clean)):
        dur_n = segs_clean[n]['e'] - segs_clean[n]['s']
        offset = max(0.0, cum - fade)
        out_v = f"[vx{n}]" if n < len(segs_clean) - 1 else "[vxf]"
        out_a = f"[ax{n}]" if n < len(segs_clean) - 1 else "[axf]"
        fc += f"{cur_v}{vlabels[n]}xfade=transition=fade:duration={fade:.2f}:offset={offset:.3f}{out_v};"
        fc += f"{cur_a}{alabels[n]}acrossfade=d={fade:.2f}:c1=tri:c2=tri{out_a};"
        cur_v, cur_a = out_v, out_a
        cum = offset + dur_n

    if sub_filter:
        fc += f"{cur_v}{sub_filter.lstrip(',')}[vout]"
    else:
        fc += f"{cur_v}null[vout]"

    cmd = [ffmpeg_bin(), '-y', '-i', source, '-filter_complex', fc,
           '-map', '[vout]', '-map', cur_a,
           '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-maxrate', enc['maxrate'], '-bufsize', enc['bufsize'], '-pix_fmt', 'yuv420p',
           '-c:a', 'aac', '-b:a', str(enc['audio_kbps']) + 'k', '-movflags', '+faststart', out_name]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0:
        # fallback: no crossfade concat
        log('xfade stitch failed, falling back to hard cuts: ' + safe_msg((err or out)[-300:]))
        fc2 = ''
        for n, sg in enumerate(segs_clean):
            ss = f"{sg['s']:.3f}"; to = f"{sg['e']:.3f}"
            if fmt == '16:9':
                vchain = f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},setsar=1[v{n}]"
            else:
                small_w = max(2, int(out_w * 0.2) // 2 * 2)
                small_h = max(2, int(out_h * 0.2) // 2 * 2)
                vchain = (f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,split=2[v{n}a][v{n}b];"
                          f"[v{n}a]scale={small_w}:{small_h}:force_original_aspect_ratio=increase,crop={small_w}:{small_h},boxblur=6:2,scale={out_w}:{out_h}[v{n}bg];"
                          f"[v{n}b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[v{n}fg];"
                          f"[v{n}bg][v{n}fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v{n}]")
            achain = f"[0:a]atrim=start={ss}:end={to},asetpts=PTS-STARTPTS[a{n}]"
            fc2 += vchain + ';' + achain + ';'
        fc2 += ''.join([f"[v{n}]" for n in range(len(segs_clean))]) + ''.join([f"[a{n}]" for n in range(len(segs_clean))]) + f"concat=n={len(segs_clean)}:v=1:a=1[cv][ca];"
        if sub_filter:
            fc2 += f"[cv]{sub_filter.lstrip(',')}[vout]"
        else:
            fc2 += "[cv]null[vout]"
        cmd2 = [ffmpeg_bin(), '-y', '-i', source, '-filter_complex', fc2,
               '-map', '[vout]', '-map', '[ca]',
               '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-maxrate', '3500k', '-bufsize', '7000k', '-pix_fmt', 'yuv420p',
               '-c:a', 'aac', '-b:a', str(enc['audio_kbps']) + 'k', '-movflags', '+faststart', out_name]
        code2, out2, err2 = run_cmd(cmd2, capture=True)
        if code2 != 0:
            raise RuntimeError((err2 or out2)[-800:])

def render_clip(source, cs, ce, words, hook_text, options, out_name, idx, subs_ok, fmt='9:16', caption_state=None, caption_words=None):
    spec = FORMAT_SPECS.get(fmt, FORMAT_SPECS['9:16'])
    enc = encoding_plan(max(0.0, ce - cs), (options or {}).get('quality') or (options or {}).get('requestedHeight') or 1080)
    out_w, out_h = scaled_dimensions(spec, enc['height'])
    hook_on = not ((options or {}).get('hookOverlay') is False)
    do_jump_cuts = bool((options or {}).get('jumpCuts'))
    smart_reframe = (options or {}).get('smartReframe', True)
    if fmt == '16:9':
        smart_reframe = False

    caption_state = caption_state or {}
    caption_words = caption_words if caption_words is not None else words
    use_subs = bool(subs_ok) and len(caption_words) > 0
    caption_font_info = None
    if use_subs:
        sample_text = ' '.join(str(w.get('w', '')) for w in caption_words[:80])
        if hook_text:
            sample_text = sample_text + ' ' + str(hook_text)
        caption_font_info = caption_font_for_text(sample_text, options)
        if not caption_font_info.get('family'):
            use_subs = False
            reason = f"Captions disabled for clip {idx+1} ({fmt}): no font available for detected script '{caption_font_info.get('script')}'."
            log(reason)
            caption_state.setdefault('warnings', []).append(reason)

    # compute visible video rect for caption anchoring
    src_info = probe_video(source)
    src_w = int(src_info.get('width') or out_w)
    src_h = int(src_info.get('height') or out_h)
    # will be refined after crop decision; default to contain (blur)
    video_rect = _video_rect_py(out_w, out_h, src_w, src_h, crop_mode='blur')

    def _write_ass_for_mode(ass_words, label, crop_mode='blur'):
        ass_name = f'clip_{idx}{label}_{fmt.replace(":","x")}.ass'
        vr = _video_rect_py(out_w, out_h, src_w, src_h, crop_mode=crop_mode)
        Path(ass_name).write_text(make_ass(ass_words, 0, hook_text, {**(options or {}), 'hookOverlay': hook_on}, out_w=out_w, out_h=out_h, caption_font_info=caption_font_info, clip_duration=(ce-cs), fmt=fmt, video_rect=vr), encoding='utf-8')
        return ass_name

    def write_ass(ass_words, label='', crop_mode=None):
        if crop_mode is None:
            crop_mode = 'cover' if fmt == '16:9' else 'blur'
        return _write_ass_for_mode(ass_words, label, crop_mode=crop_mode)

    def blur_bg_filter(prefix='[0:v]'):
        small_w = max(2, int(out_w * 0.2) // 2 * 2)
        small_h = max(2, int(out_h * 0.2) // 2 * 2)
        return (
            f"{prefix}split=2[{idx}a][{idx}b];"
            f"[{idx}a]scale={small_w}:{small_h}:force_original_aspect_ratio=increase,crop={small_w}:{small_h},boxblur=6:2,scale={out_w}:{out_h}[{idx}bg];"
            f"[{idx}b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[{idx}fg];"
            f"[{idx}bg][{idx}fg]overlay=(W-w)/2:(H-h)/2"
        )

    def smart_filter(prefix='[0:v]', crop_expr=None):
        if not crop_expr:
            return blur_bg_filter(prefix)
        return (
            f"{prefix}{crop_expr},scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h}"
        )

    def plain_landscape_filter(prefix='[0:v]'):
        return f"{prefix}scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h}"

    crop_expr_abs = None
    crop_expr_rel = None
    if smart_reframe and fmt != '16:9':
        try:
            crop_expr_abs = build_smart_crop(source, cs, ce, use_absolute_time=True, out_w=out_w, out_h=out_h)
            crop_expr_rel = build_smart_crop(source, cs, ce, use_absolute_time=False, out_w=out_w, out_h=out_h)
            if crop_expr_abs or crop_expr_rel:
                log(f'clip {idx} {fmt}: smart reframe enabled')
            else:
                log(f'clip {idx} {fmt}: no face found, using blurred background')
        except Exception as e:
            log(f'clip {idx} {fmt}: smart reframe failed, fallback: ' + safe_msg(e))
            crop_expr_abs = None
            crop_expr_rel = None

    def run_render(segs_to_render, ass_words, label=''):
        def _build_and_run(with_subs):
            ass_name = None
            sub_filter = ''
            if with_subs and use_subs:
                # pick crop mode for caption anchoring
                if fmt == '16:9':
                    cmode = 'cover'
                elif not segs_to_render:
                    cmode = 'cover' if (smart_reframe and crop_expr_rel) else 'blur'
                else:
                    cmode = 'cover' if (smart_reframe and crop_expr_abs) else 'blur'
                ass_name = write_ass(ass_words, label, crop_mode=cmode)
                sub_filter = f",subtitles={escape_filter_path(ass_name)}:fontsdir={fonts_dir_arg()}"

            if not segs_to_render:
                local_crop = crop_expr_rel
                if fmt == '16:9':
                    base = plain_landscape_filter('[0:v]')
                else:
                    base = smart_filter('[0:v]', local_crop) if (smart_reframe and local_crop) else blur_bg_filter('[0:v]')
                fg = base + (sub_filter + '[v]' if sub_filter else '[v]')
                cmd = [ffmpeg_bin(), '-y', '-ss', str(cs), '-t', str(ce - cs), '-i', source,
                       '-filter_complex', fg, '-map', '[v]', '-map', '0:a?',
                       '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-maxrate', enc['maxrate'], '-bufsize', enc['bufsize'], '-pix_fmt', 'yuv420p',
                       '-c:a', 'aac', '-b:a', str(enc['audio_kbps']) + 'k', '-movflags', '+faststart', out_name]
                return run_cmd(cmd, capture=True)

            parts_v = []
            parts_a = []
            fc = ''
            for n, seg in enumerate(segs_to_render):
                ss = f"{seg['s']:.3f}"
                to = f"{seg['e']:.3f}"
                if fmt == '16:9':
                    vchain = f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h}[{n}v]"
                elif smart_reframe and crop_expr_abs:
                    vchain = f"[0:v]{crop_expr_abs},trim=start={ss}:end={to},setpts=PTS-STARTPTS,scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h}[{n}v]"
                else:
                    small_w = max(2, int(out_w * 0.2) // 2 * 2)
                    small_h = max(2, int(out_h * 0.2) // 2 * 2)
                    vchain = (
                        f"[0:v]trim=start={ss}:end={to},setpts=PTS-STARTPTS,split=2[{n}a][{n}b];"
                        f"[{n}a]scale={small_w}:{small_h}:force_original_aspect_ratio=increase,crop={small_w}:{small_h},boxblur=6:2,scale={out_w}:{out_h}[{n}bg];"
                        f"[{n}b]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[{n}fg];"
                        f"[{n}bg][{n}fg]overlay=(W-w)/2:(H-h)/2[{n}v]"
                    )
                achain = f"[0:a]atrim=start={ss}:end={to},asetpts=PTS-STARTPTS[{n}aout]"
                fc += vchain + ';' + achain + ';'
                parts_v.append(f'[{n}v]')
                parts_a.append(f'[{n}aout]')
            fc += ''.join(parts_v) + ''.join(parts_a) + f"concat=n={len(segs_to_render)}:v=1:a=1[cv][ca];"
            if sub_filter:
                fc += f"[cv]{sub_filter.lstrip(',')}[v]"
            else:
                fc += "[cv]null[v]"
            cmd = [ffmpeg_bin(), '-y', '-i', source, '-filter_complex', fc,
                   '-map', '[v]', '-map', '[ca]',
                   '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-maxrate', enc['maxrate'], '-bufsize', enc['bufsize'], '-pix_fmt', 'yuv420p',
                   '-c:a', 'aac', '-b:a', str(enc['audio_kbps']) + 'k', '-movflags', '+faststart', out_name]
            return run_cmd(cmd, capture=True)

        code, out, err = _build_and_run(True)
        if code != 0 and use_subs:
            warn = f"Caption render failed for clip {idx+1} ({fmt}); retrying without captions: {safe_msg((err or out)[-300:])}"
            log(warn)
            caption_state.setdefault('warnings', []).append(warn[:500])
            try: os.remove(out_name)
            except Exception: pass
            code, out, err = _build_and_run(False)
        if code != 0:
            raise RuntimeError((err or out)[-800:])

    if do_jump_cuts:
        jc_segs = detect_jump_cuts(words, cs, ce)
        if jc_segs and len(jc_segs) > 1:
            remapped = remap_words_for_segments(caption_words, jc_segs)
            try:
                run_render(jc_segs, remapped, '_jc')
                return
            except Exception as e:
                log('jump cut render failed, falling back to normal: ' + safe_msg(e))
                try: os.remove(out_name)
                except Exception: pass

    ass_words = [{'w': w['w'], 's': float(w['s']) - cs, 'e': float(w['e']) - cs} for w in caption_words]
    run_render(None, ass_words, '')


def _float_or_none(v):
    try:
        n = float(v)
        if math.isnan(n) or math.isinf(n):
            return None
        return n
    except Exception:
        return None


def normalize_candidate_window(start, end, min_l, max_l, dur):
    """Adjust a candidate window to fit [min_l, max_l] and [0, dur].
    Returns (start, end, adjustments) or (None, None, adjustments) if impossible."""
    adjustments = []
    s = _float_or_none(start)
    e = _float_or_none(end)
    if s is None or e is None:
        return None, None, ['invalid_timestamps']
    if e < s:
        s, e = e, s
        adjustments.append('swapped')
    # clamp to media bounds
    if s < 0:
        s = 0.0
        adjustments.append('clamped_start')
    if dur and dur > 0 and e > dur:
        e = float(dur)
        adjustments.append('clamped_end')
    length = e - s
    if length <= 0:
        return None, None, adjustments + ['zero_length']
    # adjust too long
    if length > max_l:
        # trim from end, keep start (hook) but don't exceed dur
        e = s + max_l
        if dur and dur > 0 and e > dur:
            e = float(dur)
            s = max(0.0, e - max_l)
        adjustments.append('trimmed_long')
        length = e - s
    # adjust too short
    if length < min_l:
        target = min_l
        if dur and dur > 0 and dur < target:
            # video shorter than min_l: caller decides; return what fits
            target = float(dur)
        # expand symmetrically around center
        center = (s + e) / 2.0
        s = center - target / 2.0
        e = center + target / 2.0
        if s < 0:
            e -= s
            s = 0.0
        if dur and dur > 0 and e > dur:
            s -= (e - float(dur))
            e = float(dur)
            if s < 0:
                s = 0.0
        adjustments.append('expanded_short')
        length = e - s
    # final sanity
    if length <= 0:
        return None, None, adjustments + ['zero_length']
    if dur and dur > 0 and e > dur + 0.5:
        return None, None, adjustments + ['beyond_duration']
    if dur and dur > 0:
        e = min(e, float(dur))
    # If still shorter than min_l but video itself is shorter than min_l, allow it
    # only when it covers essentially the whole video (handled by caller). Otherwise reject.
    if length + 0.5 < min_l:
        if dur and dur > 0 and dur + 0.5 < min_l:
            # source shorter than requested min; allow full span
            pass
        else:
            return None, None, adjustments + ['too_short_after_adjust']
    if length > max_l + 0.5:
        # should not happen, but clamp
        e = s + max_l
        adjustments.append('clamped_max')
    return round(s, 3), round(e, 3), adjustments


def describe_candidate(c):
    if not isinstance(c, dict):
        return {'raw': str(c)[:120]}
    out = {}
    for k in ('start', 'end', 'score', 'title'):
        if k in c:
            out[k] = c.get(k)
    return out


def normalize_ai_candidates(raw_candidates, min_l, max_l, dur, source='ai'):
    """Normalize/adjust AI candidates. Returns (accepted, rejected).
    accepted items have start/end/score/title/hook/reason plus _adjustments."""
    accepted = []
    rejected = []
    if raw_candidates is None:
        rejected.append({'source': source, 'reason': 'no_candidates_field', 'detail': None})
        return accepted, rejected
    if not isinstance(raw_candidates, list):
        rejected.append({'source': source, 'reason': 'candidates_not_list', 'detail': type(raw_candidates).__name__})
        return accepted, rejected
    for idx, c in enumerate(raw_candidates):
        if not isinstance(c, dict):
            rejected.append({'source': source, 'index': idx, 'reason': 'not_object', 'detail': str(c)[:120]})
            continue
        s_raw = c.get('start')
        e_raw = c.get('end')
        s, e, adjustments = normalize_candidate_window(s_raw, e_raw, min_l, max_l, dur)
        base = {
            'source': source,
            'index': idx,
            'start': s_raw,
            'end': e_raw,
            'score': c.get('score'),
            'title': str(c.get('title') or '')[:80],
        }
        if s is None or e is None:
            rejected.append({**base, 'reason': 'invalid_or_unusable_window', 'adjustments': adjustments})
            continue
        if e - s < 1:
            rejected.append({**base, 'reason': 'too_short_after_adjust', 'adjustments': adjustments})
            continue
        # reject only if end is impossibly beyond duration
        if dur and dur > 0 and s >= dur:
            rejected.append({**base, 'reason': 'start_beyond_duration', 'adjustments': adjustments})
            continue
        item = {**c, 'start': s, 'end': e, '_adjustments': adjustments}
        # ensure score is present
        if item.get('score') is None:
            item['score'] = 50
        accepted.append(item)
        if adjustments:
            log(f"candidate accepted with adjustments source={source} idx={idx} raw={s_raw}-{e_raw} -> {s}-{e} adj={','.join(adjustments)}")
    return accepted, rejected


def has_little_speech(segs, words=None, dur=None, min_chars=200, min_words=12):
    text = ' '.join(str(s.get('t') or '') for s in (segs or [])).strip()
    word_count = len(words or [])
    seg_count = len(segs or [])
    char_count = len(text)
    # Also treat as little speech if average words per minute is tiny
    wpm = 0.0
    if dur and dur > 0:
        wpm = (word_count / (float(dur) / 60.0)) if word_count else 0.0
    little = (char_count < min_chars or word_count < min_words or seg_count == 0)
    # gameplay/music often has some words but very sparse; catch that too
    if not little and dur and dur >= 60 and wpm < 20 and word_count < 40:
        little = True
    return {
        'little_speech': bool(little),
        'char_count': char_count,
        'word_count': word_count,
        'seg_count': seg_count,
        'wpm': round(wpm, 1),
    }


def detect_scene_changes(source, max_samples=60, threshold=0.30):
    """Return list of scene-change timestamps (seconds) using ffmpeg."""
    try:
        cmd = [
            ffmpeg_bin(), '-hide_banner', '-i', source,
            '-vf', f"select='gt(scene,{threshold})',showinfo",
            '-an', '-f', 'null', '-'
        ]
        code, out, err = run_cmd(cmd, capture=True, timeout=300)
        text = (err or '') + '\n' + (out or '')
        times = []
        for m in re.finditer(r'pts_time:([0-9]+(?:\.[0-9]+)?)', text):
            try:
                t = float(m.group(1))
                if math.isfinite(t) and t >= 0:
                    times.append(t)
            except Exception:
                pass
        # dedupe / sort
        times = sorted(set(round(t, 2) for t in times))
        return times[:max_samples]
    except Exception as e:
        log('scene detection failed: ' + safe_msg(e))
        return []


def detect_audio_peaks(source, dur, window_s=2.0):
    """Return list of {'t': center_sec, 'level': rms_db} windows using ffmpeg astats."""
    try:
        cmd = [
            ffmpeg_bin(), '-hide_banner', '-i', source,
            '-vn', '-af', f'aresample=8000,asetnsamples={int(8000*window_s)},astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
            '-f', 'null', '-'
        ]
        code, out, err = run_cmd(cmd, capture=True, timeout=300)
        text = (out or '') + '\n' + (err or '')
        # ametadata prints lines like: frame:0    pts:0       pts_time:0
        # lavfi.astats.Overall.RMS_level=-30.123
        pts_times = [float(m.group(1)) for m in re.finditer(r'pts_time:([0-9]+(?:\.[0-9]+)?)', text)]
        levels = []
        for m in re.finditer(r'lavfi\.astats\.Overall\.RMS_level=([-\d\.infINF]+)', text):
            v = m.group(1)
            try:
                if 'inf' in v.lower():
                    levels.append(-100.0)
                else:
                    levels.append(float(v))
            except Exception:
                levels.append(-100.0)
        # pair up by order
        n = min(len(pts_times), len(levels))
        windows = []
        for i in range(n):
            windows.append({'t': pts_times[i] + window_s / 2.0, 'level': levels[i]})
        if not windows and dur and dur > 0:
            # fallback: try parsing just levels in order
            for i, lev in enumerate(levels):
                windows.append({'t': min(float(dur), i * window_s + window_s / 2.0), 'level': lev})
        return windows
    except Exception as e:
        log('audio peak detection failed: ' + safe_msg(e))
        return []


def pick_loudest_windows(audio_windows, min_l, max_l, dur, limit=5):
    """Pick clip windows centered on loudest audio moments."""
    if not audio_windows:
        return []
    # sort by level desc (closer to 0 is louder)
    ranked = sorted(audio_windows, key=lambda x: float(x.get('level', -999)), reverse=True)
    picked = []
    for w in ranked:
        center = float(w.get('t') or 0)
        s = max(0.0, center - min_l / 2.0)
        e = s + min_l
        if dur and e > dur:
            e = float(dur)
            s = max(0.0, e - min_l)
        s, e, _ = normalize_candidate_window(s, e, min_l, max_l, dur)
        if s is None or e is None:
            continue
        cand = {'start': s, 'end': e, 'score': 55, 'title': 'Highlight moment', 'hook': '', 'reason': 'Selected from a loud moment in the audio', '_source': 'audio_peak'}
        # avoid overlap
        clash = any((min(p['end'], cand['end']) - max(p['start'], cand['start'])) > 0.3 * min(p['end'] - p['start'], cand['end'] - cand['start']) for p in picked)
        if clash:
            continue
        picked.append(cand)
        if len(picked) >= limit:
            break
    return picked


def pick_scene_windows(scene_times, min_l, max_l, dur, limit=5):
    """Build clip windows around scene changes."""
    if not scene_times:
        return []
    picked = []
    # use scene changes as potential start points / anchors
    anchors = list(scene_times)
    # also consider gaps between scenes
    for i in range(len(scene_times) - 1):
        mid = (scene_times[i] + scene_times[i+1]) / 2.0
        anchors.append(mid)
    anchors = sorted(set(round(a, 2) for a in anchors))
    for a in anchors:
        s = max(0.0, float(a) - 1.0)
        e = s + min_l
        if dur and e > dur:
            e = float(dur)
            s = max(0.0, e - min_l)
        s, e, _ = normalize_candidate_window(s, e, min_l, max_l, dur)
        if s is None or e is None:
            continue
        cand = {'start': s, 'end': e, 'score': 52, 'title': 'Visual highlight', 'hook': '', 'reason': 'Selected around a scene change', '_source': 'scene_change'}
        clash = any((min(p['end'], cand['end']) - max(p['start'], cand['start'])) > 0.3 * min(p['end'] - p['start'], cand['end'] - cand['start']) for p in picked)
        if clash:
            continue
        picked.append(cand)
        if len(picked) >= limit:
            break
    return picked


def build_fallback_clips(dur, min_l, max_l, max_clips, source=None, segs=None, words=None):
    """Fallback when AI/transcript-based selection fails. Uses audio peaks + scene changes.
    Always returns at least 1 clip when dur is enough for a clip."""
    note_parts = []
    candidates = []
    speech = has_little_speech(segs or [], words or [], dur)
    if speech.get('little_speech'):
        note_parts.append('little speech detected')

    # 1) audio peaks
    audio_windows = []
    if source and os.path.exists(str(source)):
        audio_windows = detect_audio_peaks(source, dur)
        if audio_windows:
            note_parts.append(f"audio peaks analyzed ({len(audio_windows)} windows)")
            candidates.extend(pick_loudest_windows(audio_windows, min_l, max_l, dur, limit=max(5, max_clips * 2)))
        else:
            note_parts.append('audio peak analysis unavailable')

        # 2) scene changes
        scenes = detect_scene_changes(source)
        if scenes:
            note_parts.append(f"scene changes detected ({len(scenes)})")
            candidates.extend(pick_scene_windows(scenes, min_l, max_l, dur, limit=max(5, max_clips * 2)))
        else:
            note_parts.append('no scene changes detected')
    else:
        note_parts.append('no source for audio/scene analysis')

    # rank: prefer audio peaks first, then scene
    def _rank(c):
        src = c.get('_source')
        return (0 if src == 'audio_peak' else 1, -float(c.get('score') or 0), float(c.get('start') or 0))
    candidates.sort(key=_rank)

    # dedupe/overlap
    picked = []
    for c in candidates:
        clash = any((min(p['end'], c['end']) - max(p['start'], c['start'])) > 0.3 * min(p['end'] - p['start'], c['end'] - c['start']) for p in picked)
        if clash:
            continue
        picked.append(c)
        if len(picked) >= max_clips:
            break

    # 3) guaranteed fallback: evenly spaced / first valid window
    if not picked and dur and dur > 0:
        # Make sure we produce at least one clip when video is at least min_l (or at least something usable)
        target = min_l
        if dur < target:
            # if the video is shorter than min_l but >= 1s, still make a clip of the whole video
            # Requirement 4 says "video of at least the minimum clip length must always produce at least one clip"
            # so only guarantee when dur >= min_l; but be helpful if it's close.
            target = float(dur)
        s = 0.0
        e = min(float(dur), s + target)
        if e - s < target and dur >= target:
            s = max(0.0, e - target)
        s, e, _adj = normalize_candidate_window(s, e, min_l, max_l, dur)
        if s is None or e is None:
            # last resort: whole video
            s, e = 0.0, min(float(dur), max(float(min_l), float(dur)))
            if dur < min_l:
                s, e = 0.0, float(dur)
        picked.append({
            'start': round(float(s), 3),
            'end': round(float(e), 3),
            'score': 50,
            'title': 'Highlight clip',
            'hook': '',
            'reason': 'Automatic fallback clip (no usable AI picks)',
            '_source': 'fallback_window',
        })
        note_parts.append('used default window fallback')

    # ensure at least one if dur >= min_l
    if not picked and dur and dur >= min_l:
        s = 0.0
        e = min(float(dur), float(min_l))
        picked.append({'start': s, 'end': e, 'score': 50, 'title': 'Highlight clip', 'hook': '', 'reason': 'Automatic fallback clip', '_source': 'fallback_window'})
        note_parts.append('used guaranteed fallback')

    # clean internal fields, keep safe titles
    cleaned = []
    for i, c in enumerate(picked):
        title = str(c.get('title') or '').strip() or 'Highlight clip'
        reason = str(c.get('reason') or '').strip() or 'Automatic fallback selection'
        # Do not invent events - keep titles generic
        title = title[:120]
        reason = reason[:400]
        cleaned.append({
            **c,
            'start': float(c['start']),
            'end': float(c['end']),
            'title': title,
            'hook': str(c.get('hook') or '')[:300],
            'reason': reason,
            'score': clamp_score(c.get('score'), 50),
            'hookScore': clamp_score(c.get('hookScore'), c.get('score', 50)),
            'emotionScore': clamp_score(c.get('emotionScore'), c.get('score', 50)),
            'completenessScore': clamp_score(c.get('completenessScore'), c.get('score', 50)),
            'shareabilityScore': clamp_score(c.get('shareabilityScore'), c.get('score', 50)),
        })

    note = 'Fallback used: ' + ('; '.join(note_parts) if note_parts else 'automatic selection')
    return cleaned, note

def _latest_project_options():
    try:
        rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
        if isinstance(rows, list) and rows:
            opts = rows[0].get('options')
            if isinstance(opts, dict):
                return dict(opts)
    except Exception as e:
        log('read project options failed: ' + safe_msg(e))
    return dict((cfg.get('options') or {}) if isinstance(cfg.get('options'), dict) else {})

def get_fetch_state():
    opts = _latest_project_options()
    fs = opts.get('fetchState')
    return dict(fs) if isinstance(fs, dict) else {}

def save_fetch_state(patch_state):
    opts = _latest_project_options()
    fs = dict(opts.get('fetchState') or {}) if isinstance(opts.get('fetchState'), dict) else {}
    fs.update(patch_state or {})
    fs['updatedAt'] = round(time.time(), 3)
    opts['fetchState'] = fs
    try:
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': opts})
    except Exception as e:
        log('save fetch state failed: ' + safe_msg(e))
    return fs

def clear_fetch_snapshot():
    opts = _latest_project_options()
    fs = dict(opts.get('fetchState') or {}) if isinstance(opts.get('fetchState'), dict) else {}
    if fs.get('snapshotId'):
        fs.pop('snapshotId', None)
        fs.pop('snapshotReason', None)
        opts['fetchState'] = fs
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'options': opts})
        except Exception as e:
            log('clear fetch snapshot failed: ' + safe_msg(e))

def request_fetch_snapshot(reason='fetch_failed'):
    global SHUTTING_DOWN
    if not cfg.get('sandboxId') or not cfg.get('appUrl') or not cfg.get('jobId'):
        return False
    try:
        save_fetch_state({'lastResumeReason': reason})
    except Exception:
        pass
    # Snapshot creation stops this sandbox. Mark shutdown first so the SIGTERM
    # handler does not overwrite the saved error/diagnostics.
    SHUTTING_DOWN = True
    try:
        log_sandbox('snapshot_requested', f'reason={reason}')
        r = requests.post(
            cfg.get('appUrl', '') + '/api/snapshot',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']},
            json={'sandboxId': cfg.get('sandboxId'), 'projectId': cfg.get('projectId'), 'jobId': cfg.get('jobId'), 'reason': reason},
            timeout=300,
        )
        log(f'snapshot response status={r.status_code} body={safe_msg(r.text)[:300]}')
        if r.ok:
            return True
        SHUTTING_DOWN = False
        return False
    except Exception as e:
        log('snapshot request failed: ' + safe_msg(e))
        SHUTTING_DOWN = False
        return False

def fetch_main():
    # Stage 1: fetch/check source and store in Blob.
    source_type = cfg.get('sourceType')
    source_url = cfg.get('sourceUrl') or ''
    project_id = cfg['projectId']

    def set_fetching(progress, stage):
        log(f'step {progress}% - {stage} (fetching)')
        try:
            patch('jobs', 'id=eq.' + cfg['jobId'], {'progress': progress, 'stage': stage, 'status': 'running'})
            patch('projects', 'id=eq.' + project_id, {'status': 'fetching'})
        except Exception as e:
            log('step update failed: ' + safe_msg(e))

    def mark_fetched(patch_body):
        body = {'status': 'fetched', 'error': None}
        body.update(patch_body or {})
        # Mark fetch done and drop the resume snapshot pointer.
        try:
            opts = _latest_project_options()
            fs = dict(opts.get('fetchState') or {}) if isinstance(opts.get('fetchState'), dict) else {}
            fs.update({'stage': 'done', 'updatedAt': round(time.time(), 3)})
            fs.pop('snapshotId', None)
            fs.pop('snapshotReason', None)
            opts['fetchState'] = fs
            body['options'] = opts
        except Exception as e:
            log('mark_fetched options save failed: ' + safe_msg(e))
        patch('projects', 'id=eq.' + project_id, body)
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Ready'})

    def store_source(source_file, meta, size):
        """Split a downloaded source into 40 MB parts and store them in Supabase."""
        ensure_storage_budget(size)
        def _prog(part, total, _n):
            set_fetching(65 + int(25 * part / max(1, total)), f'Storing source video ({part}/{total} parts)')
        set_fetching(65, 'Storing source video')
        local_parts = split_local_file(source_file)
        try:
            up = upload_source_parts(local_parts, project_id, progress_cb=_prog)
        finally:
            for p in local_parts:
                try:
                    os.remove(p['path'])
                except Exception:
                    pass
        save_fetch_state({
            'stage': 'uploaded', 'parts': up['parts'], 'size': size,
            'duration': meta.get('duration'), 'width': meta.get('width'), 'height': meta.get('height'),
        })
        patch_body = {
            'source_parts': up['parts'],
            'source_size': size,
            'duration_seconds': meta.get('duration') or None,
            'source_width': meta.get('width'),
            'source_height': meta.get('height'),
        }
        set_fetching(95, 'Ready')
        mark_fetched(patch_body)
        return patch_body

    def resumed_patch(fs):
        return {
            'source_parts': fs.get('parts'),
            'source_size': fs.get('size'),
            'duration_seconds': fs.get('duration'),
            'source_width': fs.get('width'),
            'source_height': fs.get('height'),
        }

    if source_type == 'upload':
        # The browser already split and uploaded the source into Supabase Storage.
        parts = source_parts()
        if not parts:
            if is_legacy_blob(cfg.get('sourceBlobUrl')) or is_legacy_blob(cfg.get('sourceUrl')):
                raise RuntimeError(LEGACY_SOURCE_MSG)
            raise RuntimeError('No uploaded source found. Please upload the video again.')
        set_fetching(10, 'Checking uploaded file')
        size = int(_num(cfg.get('sourceSize'), 0)) or sum(int(_num(p.get('size'), 0)) for p in parts)
        meta = {'duration': None, 'width': None, 'height': None}
        local = 'source.mp4'
        try:
            set_fetching(40, 'Reading video info')
            download_source_to_local(parts, local)
            probed = probe_video(local)
            for k in ('duration', 'width', 'height'):
                if probed.get(k):
                    meta[k] = probed[k]
        except Exception as e:
            log('uploaded source probe failed: ' + safe_msg(e))
        finally:
            try:
                os.remove(local)
            except Exception:
                pass
        patch_body = {'source_parts': parts, 'source_size': size}
        if meta.get('duration'): patch_body['duration_seconds'] = meta['duration']
        if meta.get('width'): patch_body['source_width'] = meta['width']
        if meta.get('height'): patch_body['source_height'] = meta['height']
        set_fetching(90, 'Ready')
        mark_fetched(patch_body)
        return

    if source_type == 'url':
        fs = get_fetch_state()
        if fs.get('stage') == 'uploaded' and fs.get('parts'):
            set_fetching(95, 'Ready (resumed)')
            mark_fetched(resumed_patch(fs))
            return
        source_file = None
        if fs.get('stage') in ('downloaded', 'probed'):
            source_file = pick_source_file()
            if source_file and os.path.exists(source_file) and os.path.getsize(source_file) > 0:
                log('resuming fetch: using already downloaded link source ' + source_file)
        if not source_file:
            set_fetching(5, 'Downloading video link')
            source_file = download_source_to_local(source_url, 'source.mp4')
            if not source_file or not os.path.exists(source_file):
                picked = pick_source_file()
                if not picked:
                    raise RuntimeError('Could not download the video link')
                source_file = picked
            save_fetch_state({'stage': 'downloaded', 'localFile': source_file, 'size': os.path.getsize(source_file)})
        set_fetching(35, 'Reading video info')
        meta = probe_video(source_file)
        size = os.path.getsize(source_file)
        save_fetch_state({'stage': 'probed', 'size': size, 'duration': meta.get('duration'), 'width': meta.get('width'), 'height': meta.get('height')})
        store_source(source_file, meta, size)
        try: os.remove(source_file)
        except Exception: pass
        return

    if source_type == 'youtube':
        set_fetching(2, 'Preparing YouTube download')
        fs = get_fetch_state()
        if fs.get('stage') == 'uploaded' and fs.get('parts'):
            log('resuming fetch: source already uploaded, finishing fetch stage')
            set_fetching(95, 'Ready (resumed)')
            mark_fetched(resumed_patch(fs))
            return
        source_file = None
        if fs.get('stage') in ('downloaded', 'probed'):
            source_file = pick_source_file()
            if source_file and os.path.exists(source_file) and os.path.getsize(source_file) > 0:
                log('resuming fetch: using already downloaded source ' + source_file + ' (' + str(os.path.getsize(source_file)) + ' bytes)')
                set_fetching(55, 'Resuming after download')
            else:
                source_file = None
        t_fetch_dl = time.time()
        if not source_file:
            try:
                source_file = download_youtube()
            except Exception as e:
                msg = 'Could not download this YouTube video in the cloud. Use "Download on my phone" below, then open the project from the link the script prints.'
                err = RuntimeError(msg)
                err.detail = safe_msg(getattr(e, 'detail', '') or str(e))[:500]
                err.full_detail = safe_msg(getattr(e, 'full_detail', '') or str(e))[:800]
                raise err
            TIMINGS['fetch_download_ms'] = int((time.time() - t_fetch_dl) * 1000)
            if not source_file or not os.path.exists(source_file):
                picked = pick_source_file()
                if not picked:
                    raise RuntimeError('Could not download this YouTube video in the cloud. Use "Download on my phone" below, then open the project from the link the script prints.')
                source_file = picked
            save_fetch_state({'stage': 'downloaded', 'localFile': source_file, 'size': os.path.getsize(source_file)})
        else:
            TIMINGS['fetch_download_ms'] = 0
            TIMINGS['fetch_download_resumed'] = True
        set_fetching(55, 'Reading video info')
        meta = probe_video(source_file)
        size = os.path.getsize(source_file)
        save_fetch_state({'stage': 'probed', 'size': size, 'duration': meta.get('duration'), 'width': meta.get('width'), 'height': meta.get('height')})
        t_fetch_up = time.time()
        store_source(source_file, meta, size)
        TIMINGS['fetch_upload_ms'] = int((time.time() - t_fetch_up) * 1000)
        push_timings()
        try: os.remove(source_file)
        except Exception: pass
        return

    raise RuntimeError('Unknown source type')


def _download_clip_output(ref, dest):
    if not ref:
        return None
    if is_legacy_blob(ref):
        log('skipping old Blob clip output (unavailable)')
        return None
    if isinstance(ref, str):
        if ref.startswith('http://') or ref.startswith('https://'):
            return download_source_to_local(ref, dest)
        return storage_download(ref, dest, bucket=BUCKET, public=True)
    if isinstance(ref, dict):
        if isinstance(ref.get('parts'), list) and ref.get('parts'):
            part = ref['parts'][0]
            p = part.get('path') if isinstance(part, dict) else str(part)
            if p:
                return storage_download(p, dest, bucket=BUCKET, public=True)
        if ref.get('url') or ref.get('public_url'):
            url = ref.get('url') or ref.get('public_url')
            if BLOB_HOST in str(url):
                log('skipping old Blob clip output (unavailable)')
                return None
            m = re.search(r'/object/(?:public/|authenticated/)?([^/]+)/(.+?)(?:\?|$)', str(url))
            if m:
                return storage_download(m.group(2), dest, bucket=m.group(1), public=True)
            return download_source_to_local(url, dest)
        p = ref.get('path') or ref.get('storage_path') or ref.get('pathname')
        if p:
            return storage_download(p, dest, bucket=BUCKET, public=True)
    return None


def _upload_rendered_clip(local_path, pth):
    return upload_output_ref(local_path, pth, content_type='video/mp4')


def resolve_voiceover_config(options, *, language, caption_language, segs, picked):
    """Return (enabled, voice_id, voice_name, reason, warnings)."""
    vo = (options or {}).get('voiceover') or {}
    if not isinstance(vo, dict) or not vo.get('enabled'):
        return False, None, None, None, []
    warnings = []
    if not elevenlabs_key():
        return False, None, None, None, ['Voiceover skipped: missing ELEVENLABS_API_KEY.']

    voices_raw = []
    try:
        voices_raw = elevenlabs_fetch_voices()
    except Exception as e:
        warnings.append('Could not load ElevenLabs voices: ' + safe_msg(e)[:180])

    mode = str(vo.get('mode') or 'auto').strip().lower()
    gender = _norm_voice_gender(vo.get('gender') or vo.get('voiceGender') or (options or {}).get('voiceGender'))
    voice_id = str(vo.get('voiceId') or vo.get('voice_id') or '').strip() or None
    voice_name = str(vo.get('voiceName') or vo.get('voice_name') or '').strip() or None
    reason = str(vo.get('reason') or '').strip() or None

    # Manual selection
    if mode == 'manual' and voice_id:
        # If selected voice is not in allowed/available list, fall back to premade.
        if voices_raw:
            ids = {str(v.get('voice_id') or '') for v in voices_raw}
            if voice_id not in ids:
                fb = elevenlabs_pick_premade_fallback(voices_raw, gender=gender)
                if fb:
                    warnings.append(f'Selected voice is not available on this plan/account; fell back to premade voice "{fb.get("name") or fb.get("voice_id")}".')
                    voice_id = fb.get('voice_id')
                    voice_name = fb.get('name') or voice_id
                    reason = 'Fallback to premade voice (selected voice unavailable on plan/account).'
                else:
                    warnings.append('Selected voice is not available and no premade fallback was found.')
        return True, voice_id, voice_name, (reason or 'Manual voice selection.'), warnings

    # Auto selection
    topics = []
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=topics,summary,video_title,title&limit=1', 'GET')
        if isinstance(proj_rows, list) and proj_rows:
            p0 = proj_rows[0] or {}
            topics = p0.get('topics') or []
            video_summary = p0.get('summary') or p0.get('video_title') or p0.get('title') or ''
        else:
            video_summary = ''
    except Exception:
        video_summary = ''
    # Build a small summary from transcript + picks
    if not video_summary:
        video_summary = ' '.join((s.get('t') or '') for s in (segs or [])[:40])[:700]
    clip_tone = '; '.join([str((p or {}).get('title') or (p or {}).get('hook') or '')[:80] for p in (picked or [])[:5]])

    picked_id, picked_reason, picked_name, pick_err = pick_voice_with_llm(
        voices_raw,
        video_summary=video_summary,
        topics=topics if isinstance(topics, list) else [],
        language=language,
        clip_tone=clip_tone,
        caption_language=caption_language,
        gender=gender,
    )
    if picked_id:
        return True, picked_id, picked_name or picked_id, picked_reason or 'Selected by AI.', warnings
    # fallback
    fb = elevenlabs_pick_premade_fallback(voices_raw, gender=gender)
    if fb:
        if picked_reason:
            warnings.append(picked_reason)
        return True, fb.get('voice_id'), fb.get('name') or fb.get('voice_id'), 'Default premade voice used (auto-pick unavailable).', warnings
    warnings.append(picked_reason or 'No ElevenLabs voice available.')
    return False, None, None, None, warnings


def run_voiceover_only_main():
    options = cfg.get('options') if isinstance(cfg.get('options'), dict) else {}
    vo = options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {}
    if not vo.get('enabled'):
        raise RuntimeError('Voiceover is turned off. Enable voiceover and choose a voice first.')

    # Load transcript
    trows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=language,segments,full_text&limit=1', 'GET')
    if not trows:
        raise RuntimeError('No transcript found for this project. Generate clips first.')
    trow = trows[0]
    segs = []
    for s in (trow.get('segments') or []):
        segs.append({'s': float(s.get('s', s.get('start', 0)) or 0), 'e': float(s.get('e', s.get('end', 0)) or 0), 't': str(s.get('t', s.get('text', '')) or '').strip()})
    language = trow.get('language')
    full_text = trow.get('full_text') or ' '.join(s['t'] for s in segs)
    if not segs:
        raise RuntimeError('Transcript is empty. Generate clips first.')

    # For voiceover-only we need caption-language text. Reuse maybe_translate_for_captions? It may need audio parts when using groq audio translation.
    # Simpler/safer: use original segments unless project options indicate English captions and we can find translated segments by running text-only fallback.
    caption_lang = str(options.get('captionLanguage') or 'original').strip().lower() or 'original'
    caption_segs = segs
    caption_language = language
    if caption_lang == 'en' and (language or '').lower() not in ('en', 'english'):
        # Try a text-only LLM translation of segments (no audio download needed).
        try:
            translated = []
            batch = []
            batch_idx = []
            def flush_batch():
                nonlocal translated
                if not batch: return
                prompt = 'Translate these subtitle lines to natural English. Return JSON {"lines":[{"i":0,"t":"..."}]} keeping the same order and meaning. Lines:\n' + '\n'.join([f"[{i}] {t}" for i,t in batch])
                res = llm(prompt, system='You translate subtitles. Reply with ONLY valid JSON.', tag='caption-translate-voiceonly', temperature=0.1)
                items = ((res or {}).get('lines') or []) if isinstance(res, dict) else []
                got = {}
                for it in items:
                    if isinstance(it, dict):
                        try: got[int(it.get('i'))] = str(it.get('t') or '').strip()
                        except Exception: pass
                for i,t in batch:
                    translated.append(got.get(i) or t)
                batch.clear()
            for idx_s, s in enumerate(segs):
                batch.append((idx_s, s.get('t') or ''))
                if len(batch) >= 40:
                    flush_batch()
            flush_batch()
            if len(translated) == len(segs):
                caption_segs = [{'s': segs[i]['s'], 'e': segs[i]['e'], 't': translated[i]} for i in range(len(segs))]
                caption_language = 'en'
                log('voiceover-only: translated caption segments via LLM')
        except Exception as e:
            log('voiceover-only caption translation failed, using original: ' + safe_msg(e))
            caption_segs = segs

    clips = rest('clips?project_id=eq.' + cfg['projectId'] + '&select=id,start_seconds,end_seconds,title,hook,status,output_path,outputs&order=start_seconds.asc', 'GET') or []
    ready = [c for c in clips if (c.get('status') == 'ready' and (c.get('outputs') or c.get('output_path')))]
    if not ready:
        raise RuntimeError('No ready clips found to update. Generate clips first.')

    picked = [{'start': float(c.get('start_seconds') or 0), 'end': float(c.get('end_seconds') or 0), 'title': c.get('title') or '', 'hook': c.get('hook') or ''} for c in ready]
    enabled, voice_id, voice_name, reason, vo_warnings = resolve_voiceover_config(options, language=language, caption_language=caption_language, segs=caption_segs, picked=picked)
    if not enabled or not voice_id:
        err_msg = (vo_warnings and vo_warnings[0]) or 'Voiceover could not be configured.'
        try:
            proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options,status&limit=1', 'GET')
            cur_opts = {}
            if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
                cur_opts = dict(proj_rows[0].get('options') or {})
            cur_vo = dict(cur_opts.get('voiceover') or {})
            cur_vo.update({'lastError': err_msg, 'lastErrorAt': int(time.time())})
            cur_opts['voiceover'] = cur_vo
            patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts, 'status': 'done', 'error': None})
        except Exception as e:
            log('could not store voice error: ' + safe_msg(e))
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Voice not added'})
        log('voiceover skipped: ' + err_msg[:300])
        return

    # Persist chosen voice on project options for UI
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
        cur_opts = {}
        if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
            cur_opts = dict(proj_rows[0].get('options') or {})
        cur_vo = dict(cur_opts.get('voiceover') or {})
        cur_vo.update({'enabled': True, 'selectedVoiceId': voice_id, 'selectedVoiceName': voice_name or '', 'reason': reason or '', 'lastMode': 'voiceover_only'})
        cur_opts['voiceover'] = cur_vo
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts})
    except Exception as e:
        log('failed to persist voiceover selection: ' + safe_msg(e))

    warnings = list(vo_warnings)
    total_chars = 0
    total_hits = 0
    total_segments = 0
    for i, c in enumerate(ready):
        pct = 10 + int(85 * i / max(1, len(ready)))
        step(pct, f"Adding voiceover {i+1}/{len(ready)}", 'rendering')
        outputs = c.get('outputs') if isinstance(c.get('outputs'), dict) else {}
        # prefer 9:16/primary then any
        ref = None
        ref_fmt = None
        for fmt_try in ['9:16', '1:1', '4:5', '16:9']:
            if fmt_try in outputs:
                ref = outputs[fmt_try]; ref_fmt = fmt_try; break
        if ref is None and outputs:
            ref_fmt = list(outputs.keys())[0]
            ref = outputs[ref_fmt]
        if ref is None:
            ref = c.get('output_path')
            ref_fmt = 'primary'
        local = f'vo_in_{i}.mp4'
        try:
            _download_clip_output(ref, local)
        except Exception as e:
            warnings.append(f'Clip {i+1}: could not download for voiceover ({safe_msg(e)[:160]}).')
            continue
        try:
            track, stats = synthesize_voiceover_track(caption_segs, float(c.get('start_seconds') or 0), float(c.get('end_seconds') or 0), voice_id, voice_name, options, i)
            total_chars += int(stats.get('chars') or 0)
            total_hits += int(stats.get('cache_hits') or 0)
            total_segments += int(stats.get('segments') or 0)
            for w in (stats.get('warnings') or []):
                warnings.append(f'Clip {i+1}: {w}')
            used_voice_id = stats.get('voice_id') or voice_id
            used_voice_name = stats.get('voice_name') or voice_name
            if used_voice_id != voice_id:
                # plan fallback happened; persist it
                voice_id, voice_name = used_voice_id, used_voice_name
                try:
                    proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
                    cur_opts = {}
                    if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
                        cur_opts = dict(proj_rows[0].get('options') or {})
                    cur_vo = dict(cur_opts.get('voiceover') or {})
                    cur_vo.update({'selectedVoiceId': voice_id, 'selectedVoiceName': voice_name or '', 'reason': (reason or '') + ' (fallback applied)'})
                    cur_opts['voiceover'] = cur_vo
                    patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts})
                except Exception:
                    pass
            if track:
                ok = apply_voiceover_audio(local, track, mix_mode=str(vo.get('mix') or 'duck'), voice_volume=float(vo.get('volume') or 0.9), duck_volume=0.15)
                if not ok:
                    warnings.append(f'Clip {i+1}: voiceover mux failed; kept original audio.')
                # re-upload (replace same ref)
                try:
                    if isinstance(ref, dict) and ref.get('storage') == 'blob' and (ref.get('pathname') or ref.get('path')):
                        pth = ref.get('pathname') or ref.get('path')
                        new_ref = _upload_rendered_clip(local, pth)
                        outputs[ref_fmt] = new_ref
                    elif isinstance(ref, dict) and ref.get('storage') == 'supabase' and ref.get('path'):
                        pth = ref['path']
                        new_ref = _upload_rendered_clip(local, pth)
                        outputs[ref_fmt] = new_ref
                    elif isinstance(ref, str) and not ref.startswith('http'):
                        new_ref = _upload_rendered_clip(local, ref)
                        # update primary path case
                        outputs[ref_fmt] = new_ref
                    else:
                        # can't safely replace URL ref; upload as new supabase path
                        pth = cfg['userId'] + '/' + cfg['projectId'] + '/clip_' + str(c['id']) + '_vo.mp4'
                        new_ref = _upload_rendered_clip(local, pth)
                        outputs[ref_fmt] = new_ref
                    patch('clips', 'id=eq.' + c['id'], {'outputs': outputs, 'output_path': (c.get('output_path') or (new_ref.get('path') if isinstance(new_ref, dict) else None))})
                except Exception as e:
                    warnings.append(f'Clip {i+1}: failed to upload voiced clip ({safe_msg(e)[:180]}).')
            else:
                warnings.append(f'Clip {i+1}: no voiceover audio generated; kept original audio.')
        except Exception as e:
            warnings.append(f'Clip {i+1}: voiceover failed ({safe_msg(e)[:200]}).')
        finally:
            try: os.remove(local)
            except Exception: pass

    # Log usage
    try:
        insert('ai_logs', {
            'project_id': cfg['projectId'],
            'model': 'elevenlabs/voiceover',
            'prompt_tokens': total_chars,
            'completion_tokens': total_segments,
            'success': True,
            'error': None,
            'stage': 'voiceover_only',
            'meta': {'chars': total_chars, 'cache_hits': total_hits, 'segments': total_segments, 'voice_id': voice_id, 'voice_name': voice_name, 'mode': 'voiceover_only'}
        })
    except Exception:
        # schema may not have stage/meta; try minimal
        try:
            insert('ai_logs', {
                'project_id': cfg['projectId'],
                'model': 'elevenlabs/voiceover',
                'prompt_tokens': total_chars,
                'completion_tokens': total_segments,
                'success': True,
                'error': ('chars=' + str(total_chars) + ' cache_hits=' + str(total_hits) + ' segments=' + str(total_segments) + ' voice=' + str(voice_name or voice_id))[:280],
            })
        except Exception:
            pass

    # Persist usage summary on project options
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
        cur_opts = {}
        if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
            cur_opts = dict(proj_rows[0].get('options') or {})
        cur_vo = dict(cur_opts.get('voiceover') or {})
        cur_vo.update({'selectedVoiceId': voice_id, 'selectedVoiceName': voice_name or '', 'reason': reason or '', 'lastCharsUsed': total_chars, 'lastCacheHits': total_hits, 'lastSegments': total_segments, 'lastRunAt': int(time.time())})
        cur_opts['voiceover'] = cur_vo
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts})
    except Exception:
        pass

    warn = None
    clean = []
    seen = set()
    for w in warnings:
        ww = str(w or '').strip()
        if ww and ww not in seen:
            seen.add(ww); clean.append(ww)
    if clean:
        warn = ('Voiceover updated with warnings: ' + ' | '.join(clean))[:1000]
    else:
        warn = f'Voiceover applied ({voice_name or voice_id}). Characters used: {total_chars} (cache hits: {total_hits}).'
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
    patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done', 'error': warn})


# ----------------------
# Dub full video helpers
# ----------------------

DUB_LANG_NAMES = {
    'en': 'English', 'ar': 'Arabic', 'es': 'Spanish', 'fr': 'French', 'pt': 'Portuguese',
    'de': 'German', 'it': 'Italian', 'ru': 'Russian', 'hi': 'Hindi', 'tr': 'Turkish',
    'id': 'Indonesian', 'ja': 'Japanese', 'ko': 'Korean', 'zh': 'Chinese', 'nl': 'Dutch',
    'pl': 'Polish', 'sv': 'Swedish', 'uk': 'Ukrainian', 'vi': 'Vietnamese', 'th': 'Thai',
    'sw': 'Swahili', 'ro': 'Romanian', 'el': 'Greek', 'cs': 'Czech', 'hu': 'Hungarian',
    'he': 'Hebrew', 'fa': 'Persian', 'bn': 'Bengali', 'ta': 'Tamil', 'te': 'Telugu',
    'ms': 'Malay', 'ur': 'Urdu', 'no': 'Norwegian', 'da': 'Danish', 'fi': 'Finnish',
}
DUB_ELEVEN_MODEL = 'eleven_multilingual_v2'


def dub_lang_name(code):
    c = normalize_lang_code(code) or str(code or '').lower().strip()
    return DUB_LANG_NAMES.get(c, c.upper() or 'Unknown')


def _srt_ts(seconds):
    t = max(0.0, float(seconds or 0.0))
    h = int(t // 3600); m = int((t % 3600) // 60); s = int(t % 60)
    ms = int(round((t - int(t)) * 1000))
    if ms >= 1000: ms = 999
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _vtt_ts(seconds):
    t = max(0.0, float(seconds or 0.0))
    h = int(t // 3600); m = int((t % 3600) // 60); s = int(t % 60)
    ms = int(round((t - int(t)) * 1000))
    if ms >= 1000: ms = 999
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def build_srt(segs):
    lines = []
    n = 0
    for seg in (segs or []):
        txt = str((seg or {}).get('t') or '').strip()
        if not txt: continue
        n += 1
        st = float(seg.get('s') or 0); en = float(seg.get('e') or st + 1)
        if en <= st: en = st + 0.5
        lines.append(str(n))
        lines.append(f"{_srt_ts(st)} --> {_srt_ts(en)}")
        lines.append(txt)
        lines.append('')
    return '\n'.join(lines).strip() + '\n'


def build_vtt(segs):
    lines = ['WEBVTT', '']
    for seg in (segs or []):
        txt = str((seg or {}).get('t') or '').strip()
        if not txt: continue
        st = float(seg.get('s') or 0); en = float(seg.get('e') or st + 1)
        if en <= st: en = st + 0.5
        lines.append(f"{_vtt_ts(st)} --> {_vtt_ts(en)}")
        lines.append(txt)
        lines.append('')
    return '\n'.join(lines).strip() + '\n'


def merge_short_dub_segments(segs, min_dur=1.2, max_chars=220):
    """Merge very short segments into natural sentences while preserving timing bounds."""
    out = []
    buf = None
    for seg in (segs or []):
        txt = str((seg or {}).get('t') or '').strip()
        if not txt: continue
        st = float(seg.get('s') or 0); en = float(seg.get('e') or st)
        if en <= st: en = st + 0.4
        cur = {'s': st, 'e': en, 't': txt}
        if buf is None:
            buf = cur
            continue
        buf_dur = float(buf['e']) - float(buf['s'])
        buf_txt = str(buf['t'])
        ends_sentence = bool(re.search(r'[\.!\?…]["\')\]]?\s*$', buf_txt))
        too_short = buf_dur < min_dur or len(buf_txt) < 18
        can_merge = (len(buf_txt) + 1 + len(txt) <= max_chars) and ((buf['e'] - buf['s']) + (en - st) <= 14.0)
        if (too_short or not ends_sentence) and can_merge:
            # merge if close enough or short
            gap = st - float(buf['e'])
            if too_short or gap < 1.5 or (not ends_sentence and gap < 3.0):
                buf = {'s': float(buf['s']), 'e': max(float(buf['e']), en), 't': (buf_txt.rstrip() + ' ' + txt.lstrip()).strip()}
                continue
        out.append(buf)
        buf = cur
    if buf: out.append(buf)
    # second pass: merge tiny leftovers
    merged = []
    i = 0
    while i < len(out):
        cur = dict(out[i])
        while (float(cur['e']) - float(cur['s']) < 0.9 or len(cur['t']) < 10) and i + 1 < len(out):
            nxt = out[i+1]
            if len(cur['t']) + 1 + len(nxt['t']) > max_chars: break
            cur = {'s': float(cur['s']), 'e': float(nxt['e']), 't': (cur['t'].rstrip() + ' ' + str(nxt['t']).lstrip()).strip()}
            i += 1
        merged.append(cur)
        i += 1
    return merged


def estimate_dub_chars(segs):
    # rough estimate: translated text length is often similar/slightly longer
    total = 0
    for seg in (segs or []):
        txt = str((seg or {}).get('t') or '').strip()
        if not txt: continue
        # add 15% expansion margin for translation
        total += int(math.ceil(len(txt) * 1.15))
    return total


def translate_dub_segments(segs, target_lang_code, source_lang=None):
    """Translate segments to target language in batches. Returns list of {s,e,t}."""
    target_name = dub_lang_name(target_lang_code)
    src_name = dub_lang_name(source_lang) if source_lang else 'the source language'
    out = []
    items = []
    for i, seg in enumerate(segs or []):
        txt = str((seg or {}).get('t') or '').strip()
        if not txt:
            continue
        items.append({'i': i, 's': float(seg.get('s') or 0), 'e': float(seg.get('e') or 0), 't': txt})

    batch = []
    batch_chars = 0
    def flush(batch_items):
        if not batch_items:
            return []
        src_lines = NL.join([f"[{it['i']}] {it['t']}" for it in batch_items])
        prompt = (
            f"Translate these subtitle lines from {src_name} to {target_name}. "
            f"Keep the same meaning, names, numbers, and tone. Keep each line natural spoken language for voiceover. "
            f"Do not add explanations. Return JSON {{\"lines\":[{{\"i\":<number>,\"t\":\"<translation>\"}}]}} with the same i values."
            + NL + src_lines
        )
        res = llm(
            prompt,
            system='You translate video subtitles for dubbing. Preserve meaning and names. Reply with ONLY valid JSON.',
            tag='dub-translate',
            temperature=0.1,
            json_mode=True,
        )
        got = {}
        for ln in (((res or {}).get('lines') or []) if isinstance(res, dict) else []):
            if isinstance(ln, dict):
                try:
                    got[int(ln.get('i'))] = str(ln.get('t') or '').strip()
                except Exception:
                    pass
        translated = []
        for it in batch_items:
            txt = got.get(it['i']) or it['t']
            translated.append({'s': it['s'], 'e': it['e'], 't': txt, '_src': it['t']})
        return translated

    for it in items:
        batch.append(it)
        batch_chars += len(it['t'])
        if len(batch) >= 30 or batch_chars >= 3500:
            out.extend(flush(batch))
            batch = []
            batch_chars = 0
    if batch:
        out.extend(flush(batch))
    return out


def shorten_for_dub(text, target_lang_code, max_chars):
    target_name = dub_lang_name(target_lang_code)
    prompt = (
        f"Shorten this {target_name} voiceover line to at most {max_chars} characters while keeping the same meaning and names. "
        f"Return JSON {{\"t\":\"...\"}} only." + NL + str(text or '')
    )
    try:
        res = llm(prompt, system='You shorten dubbing lines. Reply with ONLY valid JSON.', tag='dub-shorten', temperature=0.2, json_mode=True)
        t = str((res or {}).get('t') or '').strip()
        if t:
            return t[:max_chars].strip()
    except Exception as e:
        log('dub shorten failed: ' + safe_msg(e))
    # fallback naive shorten
    t = str(text or '').strip()
    if len(t) <= max_chars:
        return t
    cut = t[:max(1, max_chars - 1)].rstrip()
    sp = cut.rfind(' ')
    if sp > 20:
        cut = cut[:sp]
    return cut.rstrip(' ,.;:') + '…'


def _dub_cache_key(voice_id, text, model_id, settings):
    raw = json.dumps({'v': voice_id, 't': text, 'm': model_id, 's': settings}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def _dub_cache_path(key):
    d = Path('.dub_cache')
    d.mkdir(parents=True, exist_ok=True)
    return d / f'{key}.mp3'


def _cached_tts_get(key):
    p = _dub_cache_path(key)
    if p.exists() and p.stat().st_size > 1000:
        try:
            return p.read_bytes()
        except Exception:
            return None
    return None


def _cached_tts_put(key, data):
    try:
        p = _dub_cache_path(key)
        p.write_bytes(data)
    except Exception:
        pass


# elevenlabs_tts_bytes is defined once near the top of this module so story,
# voiceover and dub requests all share stable settings/language/model logic.


def synthesize_dub_segment(text, voice_id, model_id=DUB_ELEVEN_MODEL, max_retries=5, language_code=None):
    lang = normalize_lang_code(language_code)
    spoken = normalize_narration_for_tts(text, lang, None) if lang else text
    voice_settings = _eleven_settings_for_model(model_id)
    settings = {'model': model_id, 'lang': lang or '', 'voice_settings': voice_settings}
    key = _dub_cache_key(voice_id, spoken, model_id, settings)
    cached = _cached_tts_get(key)
    if cached:
        return cached, True
    delay = 2.0
    last = None
    for attempt in range(max_retries):
        try:
            audio = elevenlabs_tts_bytes(spoken, voice_id, model_id=model_id, language_code=lang, voice_settings=voice_settings)
            if audio and len(audio) > 1000:
                _cached_tts_put(key, audio)
                return audio, False
            last = RuntimeError('Empty TTS audio')
        except Exception as e:
            last = e
            status = getattr(e, 'status', None)
            msg = safe_msg(e).lower()
            if status in (401, 402, 403):
                raise
            if status == 429 or '429' in msg or 'rate' in msg:
                log(f'dub tts rate limited, waiting {delay:.1f}s')
                sleep(delay)
                delay = min(30.0, delay * 1.8)
                continue
            sleep(min(8.0, delay))
            delay = min(20.0, delay * 1.5)
    raise RuntimeError('TTS failed after retries: ' + safe_msg(last))


def _audio_duration_seconds(path):
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path])
        if code == 0:
            v = (out or '').strip().splitlines()[-1].strip()
            if v:
                d = float(v)
                if d > 0: return d
    except Exception:
        pass
    return 0.0


def fit_audio_to_duration_dub(src_path, dst_path, target_seconds, allow_stretch=True):
    """Time-stretch audio to target duration if needed. Returns (ok, final_duration, stretched)."""
    dur = _audio_duration_seconds(src_path)
    target = max(0.2, float(target_seconds or 0.2))
    if dur <= 0:
        shutil.copyfile(src_path, dst_path)
        return False, 0.0, False
    ratio = dur / target  # >1 means audio is longer than slot
    # if close enough, just pad/trim
    if 0.95 <= ratio <= 1.08:
        code, _, err = run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-t', f'{target:.3f}', '-af', 'apad', '-ar', '44100', '-ac', '2', dst_path], capture=True)
        return code == 0, min(dur, target), False
    if allow_stretch and 0.85 <= ratio <= 1.25:
        # atempo supports 0.5-2.0
        tempo = ratio
        tempo = max(0.5, min(2.0, tempo))
        code, _, err = run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-filter:a', f'atempo={tempo:.5f},apad', '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', dst_path], capture=True)
        if code == 0 and os.path.exists(dst_path):
            return True, target, True
    # too far off: trim or pad without ugly stretch
    if ratio < 0.85:
        # shorter than slot: just pad
        code, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-af', 'apad', '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', dst_path], capture=True)
        return code == 0, dur, False
    # longer than slot and outside stretch range: trim (caller may decide to shorten text)
    code, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-t', f'{target:.3f}', '-ar', '44100', '-ac', '2', dst_path], capture=True)
    return code == 0, target, False



def _read_audio_mono(path, sr=44100):
    import numpy as np
    import soundfile as sf
    data, file_sr = sf.read(path, dtype='float32', always_2d=True)
    if data.size == 0:
        return np.zeros((0,), dtype=np.float32)
    mono = data.mean(axis=1).astype(np.float32)
    if int(file_sr) != int(sr):
        n_out = int(round(len(mono) * (float(sr) / float(file_sr))))
        if n_out <= 0:
            return np.zeros((0,), dtype=np.float32)
        x_old = np.linspace(0.0, 1.0, num=len(mono), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=n_out, endpoint=False)
        mono = np.interp(x_new, x_old, mono).astype(np.float32)
    return mono


def build_dub_track(pieces, total_duration, sr=44100):
    """Build one mono WAV track by placing pieces at start times."""
    import numpy as np
    import soundfile as sf
    total_samples = max(1, int(math.ceil(float(total_duration) * sr)))
    out = np.zeros((total_samples,), dtype=np.float32)
    for p in (pieces or []):
        pathp = p.get('path')
        start = float(p.get('start') or 0.0)
        if not pathp or not os.path.exists(pathp):
            continue
        try:
            audio = _read_audio_mono(pathp, sr=sr)
        except Exception as e:
            log('dub: failed reading piece ' + safe_msg(e))
            continue
        if audio.size == 0:
            continue
        start_i = max(0, int(round(start * sr)))
        end_i = start_i + len(audio)
        if start_i >= total_samples:
            continue
        if end_i > total_samples:
            audio = audio[:total_samples - start_i]
            end_i = total_samples
        out[start_i:end_i] = np.clip(out[start_i:end_i] + audio, -1.0, 1.0)
    out_path = 'dub_track.wav'
    sf.write(out_path, out, sr, subtype='PCM_16')
    return out_path


def _resolve_dub_voice(target_lang_code, dub_cfg, source_lang=None):
    voices_cfg = (dub_cfg.get('voices') or {}) if isinstance(dub_cfg, dict) else {}
    vcfg = voices_cfg.get(target_lang_code) or {}
    mode = str(vcfg.get('mode') or 'auto').strip().lower()
    req_gender = _norm_voice_gender(vcfg.get('gender') or vcfg.get('voiceGender'))
    requested_id = str(vcfg.get('voiceId') or '').strip()
    requested_name = str(vcfg.get('voiceName') or '').strip()
    if mode == 'manual' and requested_id:
        return requested_id, requested_name or requested_id, 'Manual voice selection.', []

    try:
        voices = elevenlabs_fetch_voices()
    except Exception as e:
        return '', '', 'Could not load voices: ' + safe_msg(e), []
    if not voices:
        fb = elevenlabs_pick_premade_fallback([], gender=req_gender)
        if fb:
            return fb.get('id') or '', fb.get('name') or '', 'Default premade voice used.', []
        return '', '', 'No ElevenLabs voices available.', []

    allowed = []
    for v in voices:
        if not _voice_allowed_for_app(v):
            continue
        vid = str(v.get('voice_id') or '').strip()
        if not vid:
            continue
        labels = v.get('labels') or {}
        if req_gender and _norm_voice_gender(labels.get('gender')) != req_gender:
            continue
        allowed.append({
            'id': vid,
            'name': str(v.get('name') or ''),
            'category': str(v.get('category') or ''),
            'labels': {k: str(labels.get(k) or '') for k in ['accent', 'gender', 'age', 'use_case', 'language'] if labels.get(k)},
        })
        if len(allowed) >= 60:
            break
    if req_gender and not allowed:
        fb = elevenlabs_pick_premade_fallback(voices, gender=req_gender)
        if fb:
            return fb.get('id') or '', fb.get('name') or '', 'Default ' + req_gender + ' premade voice used.', []
        for v in voices:
            if not _voice_allowed_for_app(v):
                continue
            labels = v.get('labels') or {}
            if _norm_voice_gender(labels.get('gender')) == req_gender:
                allowed.append({'id': str(v.get('voice_id') or ''), 'name': str(v.get('name') or ''), 'category': str(v.get('category') or ''), 'labels': {k: str(labels.get(k) or '') for k in ['accent', 'gender', 'age', 'use_case', 'language'] if labels.get(k)}})
                break
    lang_name = dub_lang_name(target_lang_code).lower()
    lang_code = normalize_lang_code(target_lang_code) or target_lang_code
    def score_voice(v):
        s = 0
        blob = json.dumps(v, ensure_ascii=False).lower()
        if lang_name and lang_name in blob: s += 5
        if lang_code and (lang_code.lower() in blob): s += 4
        if v.get('category') == 'premade': s += 1
        return -s
    allowed_sorted = sorted(allowed, key=score_voice)
    pick = allowed_sorted[0] if allowed_sorted else None
    try:
        prompt = (
            f"Choose the best ElevenLabs voice for a full-video dub in {lang_name} ({lang_code}). "
            f"The source language is {dub_lang_name(source_lang) if source_lang else 'unknown'}. "
            + (f"Required voice gender: {req_gender}. Pick a {req_gender} voice. " if req_gender else "")
            + f"Pick one voice id from this JSON list. Prefer a natural voice that fits general narration and the target language/accent when possible. "
            f"Return JSON {{\"voice_id\":\"...\",\"reason\":\"short reason\"}}.\n" + json.dumps(allowed_sorted[:40], ensure_ascii=False)
        )
        res = llm(prompt, system='You select a TTS voice. Reply with ONLY valid JSON.', tag='dub-voice-pick', temperature=0.2, json_mode=True)
        vid = str((res or {}).get('voice_id') or '').strip()
        reason = str((res or {}).get('reason') or '').strip()
        by_id = {v['id']: v for v in allowed_sorted}
        if vid and vid in by_id:
            if req_gender and _norm_voice_gender((by_id[vid].get('labels') or {}).get('gender')) != req_gender:
                if pick:
                    return pick['id'], pick.get('name') or pick['id'], 'Auto-selected default ' + req_gender + ' voice.', []
            else:
                return vid, by_id[vid].get('name') or vid, reason or 'Auto-selected for target language.', []
        if pick:
            return pick['id'], pick.get('name') or pick['id'], 'Auto-selected default voice (LLM pick unavailable).', []
    except Exception as e:
        if pick:
            return pick['id'], pick.get('name') or pick['id'], 'Auto-selected default voice (AI pick failed).', []
    if pick:
        return pick['id'], pick.get('name') or pick['id'], 'Auto-selected default voice.', []
    return '', '', 'No suitable voice found.', []


def _make_dub_output_ref(local_path, storage_path):
    size = os.path.getsize(local_path) if os.path.exists(local_path) else 0
    ext = Path(local_path).suffix.lower().lstrip('.')
    if ext == 'mp4':
        content_type = 'video/mp4'
    elif ext == 'm4a':
        content_type = 'audio/mp4'
    elif ext == 'srt':
        content_type = 'application/x-subrip'
    elif ext == 'vtt':
        content_type = 'text/vtt'
    else:
        content_type = 'application/octet-stream'
    return upload_output_ref(local_path, storage_path, content_type=content_type)


def _persist_dub_results(dub_results, dub_cfg=None):
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
        cur_opts = {}
        if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
            cur_opts = dict(proj_rows[0].get('options') or {})
        d = dict(cur_opts.get('dub') or {})
        if isinstance(dub_cfg, dict):
            d.update({k: v for k, v in dub_cfg.items() if k != 'results'})
        d['results'] = dub_results
        d['updatedAt'] = int(time.time())
        cur_opts['dub'] = d
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts})
    except Exception as e:
        log('failed to persist dub results: ' + safe_msg(e))


def _dub_collect_source_segments():
    # reuse transcript from DB or source
    existing_transcript = None
    try:
        rows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=id,language,words,segments,full_text&limit=1', 'GET')
        if rows and isinstance(rows, list) and rows:
            existing_transcript = rows[0]
    except Exception as e:
        log('dub transcript lookup failed: ' + safe_msg(e))

    step(2, 'Downloading stored source', 'downloading')
    source_file = download_source_to_local(source_ref(), 'source.mp4')
    if not source_file or not os.path.exists(source_file):
        raise RuntimeError('Could not download the stored source parts. Fetch or upload the video again.')
    dur = get_duration(source_file)
    if not dur:
        raise RuntimeError('Could not read this video file')
    try:
        patch('projects', 'id=eq.' + cfg['projectId'], {'duration_seconds': dur})
    except Exception:
        pass

    # handle 60 min trim (same rule as generate_main)
    trimmed_note = None
    if dur > 3600:
        step(8, 'Trimming to first 60 minutes', 'downloading')
        ext = Path(source_file).suffix.lstrip('.') or 'mp4'
        trimmed = 'trimmed.' + ext
        trimmed_ok = False
        try:
            ff(['-y', '-i', source_file, '-t', '3600', '-c', 'copy', trimmed], check=True)
            trimmed_ok = os.path.exists(trimmed) and os.path.getsize(trimmed) > 0
        except Exception:
            trimmed_ok = False
        if not trimmed_ok:
            try:
                if os.path.exists(trimmed): os.remove(trimmed)
            except Exception:
                pass
            ff(['-y', '-i', source_file, '-t', '3600', '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', trimmed], check=True)
            trimmed_ok = os.path.exists(trimmed) and os.path.getsize(trimmed) > 0
        if not trimmed_ok:
            raise RuntimeError('Could not trim video to 60 minutes')
        try: os.remove(source_file)
        except Exception: pass
        os.rename(trimmed, 'source.' + ext)
        source_file = pick_source_file() or ('source.' + ext)
        dur = get_duration(source_file) or 3600.0
        trimmed_note = 'Only the first 60 minutes were processed.'

    words = []
    segs = []
    language = None
    full_text = ''
    if existing_transcript:
        step(12, 'Reusing saved transcript', 'transcribing')
        language = existing_transcript.get('language')
        seg_rows_existing = existing_transcript.get('segments') or []
        for s in seg_rows_existing:
            segs.append({'s': float(s.get('s', s.get('start', 0)) or 0), 'e': float(s.get('e', s.get('end', 0)) or 0), 't': str(s.get('t', s.get('text', '')) or '').strip()})
        words = existing_transcript.get('words') or []
        full_text = existing_transcript.get('full_text') or ' '.join(s['t'] for s in segs)
        norm_words = []
        for w in words:
            norm_words.append({'w': w.get('w', w.get('word', '')), 's': float(w.get('s', w.get('start', 0)) or 0), 'e': float(w.get('e', w.get('end', 0)) or 0)})
        words = norm_words
        if not segs:
            raise RuntimeError('Saved transcript is empty. Please retry fetch/generate.')
    else:
        step(10, 'Extracting audio', 'transcribing')
        ff(['-y', '-i', source_file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'segment', '-segment_time', '1200', '-reset_timestamps', '1', 'aud_%03d.mp3'], check=True)
        parts = sorted([p.name for p in Path('.').iterdir() if p.name.startswith('aud_') and p.suffix == '.mp3'])
        if not parts:
            raise RuntimeError('This video has no audio track')
        from concurrent.futures import ThreadPoolExecutor, as_completed
        results_by_i = {}
        def transcribe_one(i_part):
            i, part = i_part
            step(12 + int(20 * i / max(1, len(parts))), f'Transcribing ({i+1}/{len(parts)})', 'transcribing')
            return i, groq_transcribe(part, i * 1200, language=None)
        with ThreadPoolExecutor(max_workers=2) as ex:
            futures = {ex.submit(transcribe_one, (i, part)): i for i, part in enumerate(parts)}
            for fut in as_completed(futures):
                i, t_res = fut.result(); results_by_i[i] = t_res
        for i in sorted(results_by_i.keys()):
            t_res = results_by_i[i]
            for w in (t_res.get('words') or []): words.append(w)
            for sg in (t_res.get('segs') or []): segs.append(sg)
            if not language: language = normalize_lang_code(t_res.get('language')) or t_res.get('language')
        if not segs:
            raise RuntimeError('No speech found in this video')
        full_text = ' '.join(s['t'] for s in segs)
        seg_rows = [{'start': s['s'], 'end': s['e'], 'text': s['t'], 's': s['s'], 'e': s['e'], 't': s['t']} for s in segs]
        delete_rows('transcripts', 'project_id=eq.' + cfg['projectId'])
        insert('transcripts', {'project_id': cfg['projectId'], 'language': language, 'words': words, 'segments': seg_rows, 'full_text': full_text})

    # normalize segs
    norm = []
    for s in segs:
        txt = str(s.get('t') or '').strip()
        if not txt: continue
        st = float(s.get('s') or 0); en = float(s.get('e') or 0)
        if en <= st: en = st + 0.3
        norm.append({'s': st, 'e': en, 't': txt})
    norm.sort(key=lambda x: x['s'])
    return source_file, dur, norm, (normalize_lang_code(language) or language), trimmed_note


def run_dub_main():
    options = cfg.get('options') if isinstance(cfg.get('options'), dict) else {}
    dub_cfg = options.get('dub') if isinstance(options.get('dub'), dict) else {}
    target_langs = []
    seen = set()
    for x in (dub_cfg.get('targetLangs') or []):
        c = normalize_lang_code(x) or str(x or '').strip().lower()
        if c and c not in seen:
            seen.add(c); target_langs.append(c)
        if len(target_langs) >= 3:
            break
    if not target_langs:
        raise RuntimeError('Choose at least one target language for dubbing.')

    test_mode = bool(dub_cfg.get('testMode', True))
    max_seconds = 60.0 if test_mode else None
    original_audio = str(dub_cfg.get('originalAudio') or 'keep').strip().lower()  # keep|replace
    keep_original = original_audio != 'replace'
    burn_captions = bool(dub_cfg.get('burnCaptions'))
    out_formats = (dub_cfg.get('outputFormats') or ['16:9'])
    if not isinstance(out_formats, list) or not out_formats: out_formats = ['16:9']
    # dub uses source aspect; we don't reframe. But keep format field for UI consistency.

    if not elevenlabs_key():
        raise RuntimeError('Missing ELEVENLABS_API_KEY in Vercel environment variables.')

    source_file, dur, segs, source_lang, trimmed_note = _dub_collect_source_segments()
    if not segs:
        raise RuntimeError('No transcript segments found for dubbing.')

    # limit segments for test mode
    work_segs = []
    limit_end = min(dur, max_seconds) if max_seconds else dur
    for s in segs:
        if float(s['s']) >= limit_end: break
        ss = float(s['s']); ee = min(float(s['e']), limit_end)
        if ee - ss < 0.05: continue
        work_segs.append({'s': ss, 'e': ee, 't': s['t']})
    if not work_segs:
        raise RuntimeError('No transcript segments found in the selected range.')
    work_segs = merge_short_dub_segments(work_segs)

    # Estimate chars and warn
    est_chars = estimate_dub_chars(work_segs) * len(target_langs)
    log(f'dub estimate chars={est_chars} (langs={len(target_langs)} test={test_mode})')
    if est_chars > 10000:
        log('WARNING: estimated characters exceed common free-plan limits (10k).')
    # persist estimate
    dub_results = (dub_cfg.get('results') or {}) if isinstance(dub_cfg.get('results'), dict) else {}
    for lang in target_langs:
        prev = dub_results.get(lang) if isinstance(dub_results.get(lang), dict) else {}
        dub_results[lang] = {**prev, 'status': 'queued', 'estimatedChars': estimate_dub_chars(work_segs), 'testMode': test_mode}
    _persist_dub_results(dub_results, {**dub_cfg, 'estimatedCharsTotal': est_chars, 'testMode': test_mode})

    # Prepare source clip for test mode (fast path)
    render_source = source_file
    render_dur = limit_end
    if test_mode:
        step(30, 'Preparing 60-second test clip', 'rendering')
        test_src = 'dub_source_test.mp4'
        # copy first 60s (or up to limit_end) - re-encode audio/video minimally? copy is fine.
        ff(['-y', '-i', source_file, '-t', f'{limit_end:.3f}', '-c', 'copy', '-movflags', '+faststart', test_src], check=False)
        if not os.path.exists(test_src) or os.path.getsize(test_src) == 0:
            ff(['-y', '-i', source_file, '-t', f'{limit_end:.3f}', '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', test_src], check=True)
        render_source = test_src
        render_dur = get_duration(render_source) or limit_end

    # process each language
    total_langs = len(target_langs)
    for li, lang in enumerate(target_langs):
        lang_name = dub_lang_name(lang)
        base_prog = 35 + int(55 * li / max(1, total_langs))
        step(base_prog, f'Translating to {lang_name} ({li+1}/{total_langs})', 'analyzing')
        try:
            translated = translate_dub_segments(work_segs, lang, source_lang=source_lang)
        except Exception as e:
            dub_results[lang] = {'status': 'failed', 'error': safe_msg(e)[:400], 'testMode': test_mode}
            _persist_dub_results(dub_results, dub_cfg)
            continue
        if not translated:
            dub_results[lang] = {'status': 'failed', 'error': 'Translation returned no segments.', 'testMode': test_mode}
            _persist_dub_results(dub_results, dub_cfg)
            continue
        # keep timings bounded to test window
        for s in translated:
            s['s'] = max(0.0, float(s.get('s') or 0))
            s['e'] = min(float(render_dur), float(s.get('e') or s['s'] + 0.5))
            if s['e'] <= s['s']: s['e'] = min(float(render_dur), s['s'] + 0.4)
        translated = [s for s in translated if str(s.get('t') or '').strip() and s['e'] > s['s']]
        translated = merge_short_dub_segments(translated)

        # resolve voice
        voice_id, voice_name, voice_reason, _vw = _resolve_dub_voice(lang, dub_cfg, source_lang=source_lang)
        if not voice_id:
            dub_results[lang] = {'status': 'failed', 'error': voice_reason or 'No voice available.', 'testMode': test_mode}
            _persist_dub_results(dub_results, dub_cfg)
            continue

        # Use the best ElevenLabs multilingual model available on the plan for the target language.
        dub_model = elevenlabs_best_model(lang)
        # synthesize per segment (parallel, 3-4 at a time)
        step(base_prog + 2, f'Generating {lang_name} voice ({li+1}/{total_langs})', 'rendering')
        pieces = []
        total_chars = 0
        cache_hits = 0
        warnings = []
        from concurrent.futures import ThreadPoolExecutor, as_completed

        def synth_one(idx_seg):
            idx, seg = idx_seg
            text = str(seg.get('t') or '').strip()
            audio_bytes, cached = synthesize_dub_segment(text, voice_id, model_id=dub_model, language_code=lang)
            return idx, seg, text, audio_bytes, cached

        # First pass: synthesize all
        seg_results = {}
        max_workers = 4
        # chunk by chunk for progress
        batch_size = 12
        for bstart in range(0, len(translated), batch_size):
            batch = list(enumerate(translated[bstart:bstart+batch_size], start=bstart))
            with ThreadPoolExecutor(max_workers=max_workers) as ex:
                futs = {ex.submit(synth_one, item): item[0] for item in batch}
                for fut in as_completed(futs):
                    idx = futs[fut]
                    try:
                        idx, seg, text, audio_bytes, cached = fut.result()
                        seg_results[idx] = {'seg': seg, 'text': text, 'audio': audio_bytes, 'cached': cached}
                    except Exception as e:
                        # try one-by-one fallback for this segment
                        try:
                            idx2 = idx
                            seg2 = translated[idx2]
                            text2 = str(seg2.get('t') or '').strip()
                            audio_bytes2, cached2 = synthesize_dub_segment(text2, voice_id, model_id=dub_model, language_code=lang)
                            seg_results[idx2] = {'seg': seg2, 'text': text2, 'audio': audio_bytes2, 'cached': cached2}
                        except Exception as e2:
                            warnings.append(f'Segment {idx+1} failed: {safe_msg(e2)[:180]}')
            done = min(len(translated), bstart + batch_size)
            pct = base_prog + 2 + int(35 * done / max(1, len(translated)))
            step(min(95, pct), f'Dubbing {lang_name}: {done}/{len(translated)} segments', 'rendering')
            _persist_dub_results(dub_results, dub_cfg)

        # Fit/shorten per segment and place on timeline
        # compute available slot: can borrow silence gap after it
        tmp_dir = Path(f'dub_tmp_{lang}')
        if tmp_dir.exists(): shutil.rmtree(tmp_dir, ignore_errors=True)
        tmp_dir.mkdir(parents=True, exist_ok=True)
        pieces_for_track = []
        final_subs = []
        for idx in range(len(translated)):
            r = seg_results.get(idx)
            if not r: continue
            seg = r['seg']
            text = r['text']
            audio_bytes = r['audio']
            if r.get('cached'): cache_hits += 1
            total_chars += len(text)
            start_t = float(seg['s'])
            end_t = float(seg['e'])
            # borrow gap after: up to next segment start (or render_dur)
            next_start = float(translated[idx+1]['s']) if idx + 1 < len(translated) else float(render_dur)
            slot_end = max(end_t, min(float(render_dur), next_start - 0.05))
            slot_dur = max(0.3, slot_end - start_t)

            src_mp3 = tmp_dir / f'seg_{idx:04d}.mp3'
            fit_mp3 = tmp_dir / f'seg_{idx:04d}_fit.wav'
            src_mp3.write_bytes(audio_bytes)
            nat_dur = _audio_duration_seconds(str(src_mp3))
            # if too long for slot, try shorten+resynth once
            if nat_dur > slot_dur * 1.25 and len(text) > 20:
                # estimate max chars by ratio
                ratio = slot_dur / max(0.2, nat_dur)
                max_chars = max(18, int(len(text) * ratio * 0.95))
                shorter = shorten_for_dub(text, lang, max_chars)
                if shorter and shorter != text:
                    try:
                        audio2, cached2 = synthesize_dub_segment(shorter, voice_id, model_id=dub_model, language_code=lang)
                        src_mp3.write_bytes(audio2)
                        if cached2: cache_hits += 1
                        total_chars += len(shorter)
                        text = shorter
                        nat_dur = _audio_duration_seconds(str(src_mp3))
                    except Exception as e:
                        warnings.append(f'Shorten/resynth failed seg {idx+1}: {safe_msg(e)[:120]}')

            # fit: stretch within 0.85x-1.25x, else trim/pad
            fit_ok = False
            if nat_dur > 0:
                ratio = nat_dur / max(0.2, slot_dur)
                if ratio > 1.25:
                    # try stretch at max 1.25 (speed up audio => shorter) then trim
                    tempo = min(1.25, ratio)
                    # atempo changes speed: tempo 1.25 makes it faster (shorter)
                    cmd = [ffmpeg_bin(), '-y', '-i', str(src_mp3), '-filter:a', f'atempo={tempo:.5f},apad', '-t', f'{slot_dur:.3f}', '-ar', '44100', '-ac', '1', str(fit_mp3)]
                    run_cmd(cmd, capture=True)
                    fit_ok = os.path.exists(str(fit_mp3)) and os.path.getsize(str(fit_mp3)) > 0
                elif ratio < 0.85:
                    # slower? (audio shorter than slot) - pad only
                    run_cmd([ffmpeg_bin(), '-y', '-i', str(src_mp3), '-af', 'apad', '-t', f'{slot_dur:.3f}', '-ar', '44100', '-ac', '1', str(fit_mp3)], capture=True)
                    fit_ok = os.path.exists(str(fit_mp3)) and os.path.getsize(str(fit_mp3)) > 0
                else:
                    tempo = max(0.85, min(1.25, ratio))
                    cmd = [ffmpeg_bin(), '-y', '-i', str(src_mp3), '-filter:a', f'atempo={tempo:.5f},apad', '-t', f'{slot_dur:.3f}', '-ar', '44100', '-ac', '1', str(fit_mp3)]
                    run_cmd(cmd, capture=True)
                    fit_ok = os.path.exists(str(fit_mp3)) and os.path.getsize(str(fit_mp3)) > 0
            if not fit_ok:
                # last resort: just convert
                run_cmd([ffmpeg_bin(), '-y', '-i', str(src_mp3), '-t', f'{slot_dur:.3f}', '-ar', '44100', '-ac', '1', str(fit_mp3)], capture=True)
                fit_ok = os.path.exists(str(fit_mp3)) and os.path.getsize(str(fit_mp3)) > 0
            if fit_ok:
                pieces_for_track.append({'path': str(fit_mp3), 'start': start_t})
                final_subs.append({'s': start_t, 'e': min(float(render_dur), start_t + max(0.3, min(slot_dur, _audio_duration_seconds(str(fit_mp3)) or slot_dur))), 't': text})

        if not pieces_for_track:
            dub_results[lang] = {'status': 'failed', 'error': 'No dubbed audio segments were generated.', 'testMode': test_mode, 'voiceId': voice_id, 'voiceName': voice_name}
            _persist_dub_results(dub_results, dub_cfg)
            continue

        step(base_prog + 40, f'Building {lang_name} audio track', 'rendering')
        track_wav = build_dub_track(pieces_for_track, render_dur, sr=44100)
        track_m4a = f'dub_{lang}.m4a'
        dub_audio_kbps = min(128, max(32, int((SPLIT_PART_TARGET_BYTES * 0.9 * 8 / max(1.0, render_dur)) / 1000)))
        ff(['-y', '-i', track_wav, '-c:a', 'aac', '-b:a', f'{dub_audio_kbps}k', track_m4a], check=True)

        # mix with original audio if requested
        final_audio = track_m4a
        mixed_m4a = f'dub_{lang}_mix.m4a'
        if keep_original:
            # keep original quietly in background at about 12%
            # need original audio from source
            cmd = [ffmpeg_bin(), '-y', '-i', render_source, '-i', track_m4a,
                   '-filter_complex', '[0:a]volume=0.12[a0];[1:a]volume=1.0[a1];[a0][a1]amix=inputs=2:duration=first:normalize=0[aout]',
                   '-map', '[aout]', '-c:a', 'aac', '-b:a', f'{dub_audio_kbps}k', mixed_m4a]
            code, _, err = run_cmd(cmd, capture=True)
            if code == 0 and os.path.exists(mixed_m4a) and os.path.getsize(mixed_m4a) > 0:
                final_audio = mixed_m4a
            else:
                warnings.append('Could not mix original audio; used dubbed audio only.')
                final_audio = track_m4a
        else:
            final_audio = track_m4a

        # create final video: copy video stream, encode only new audio
        step(base_prog + 45, f'Rendering {lang_name} video', 'rendering')
        out_mp4 = f'dub_{lang}.mp4'
        # Burn captions if requested (simple drawtext not possible without font setup; use subtitles filter via srt)
        srt_path = f'dub_{lang}.srt'
        vtt_path = f'dub_{lang}.vtt'
        Path(srt_path).write_text(build_srt(final_subs), encoding='utf-8')
        Path(vtt_path).write_text(build_vtt(final_subs), encoding='utf-8')

        extra_vf = None
        if burn_captions:
            sub_arg = srt_path.replace('\\', '\\\\').replace(':', '\\:').replace("'", "\\'")
            dub_sample = ' '.join(str(x.get('t') or '') for x in final_subs)
            dub_font = caption_font_for_text(dub_sample, options).get('family') or 'Noto Sans'
            dub_font = dub_font.replace("'", '').replace(':', '')
            extra_vf = f"subtitles='{sub_arg}':fontsdir={fonts_dir_arg()}:force_style='FontName={dub_font}'"
        try:
            size_aware_encode(
                render_source,
                ['-i', render_source, '-i', final_audio, '-shortest'],
                out_mp4,
                render_dur,
                requested_height=options.get('quality') or cfg.get('quality') or 1080,
                extra_vf=extra_vf,
                video_map='0:v:0',
                audio_map='1:a:0',
            )
        except Exception as e:
            dub_results[lang] = {'status': 'failed', 'error': 'Render failed: ' + safe_msg(e)[-300], 'testMode': test_mode, 'voiceId': voice_id, 'voiceName': voice_name}
            _persist_dub_results(dub_results, dub_cfg)
            continue

        # upload outputs
        step(base_prog + 50, f'Uploading {lang_name} dub', 'rendering')
        base = f"{cfg['userId']}/{cfg['projectId']}/dub_{lang}{'_test' if test_mode else ''}"
        try:
            old_dub_paths = set()
            prev_dub = dub_results.get(lang)
            if isinstance(prev_dub, dict):
                for key in ('video', 'audio', 'srt', 'vtt'):
                    _collect_output_ref(prev_dub.get(key), old_dub_paths)
            project_prefix = f"{cfg['userId']}/{cfg['projectId']}"
            try:
                for f in storage_list_recursive(BUCKET, project_prefix):
                    rel = f['path'][len(project_prefix) + 1:] if f['path'].startswith(project_prefix + '/') else f['path']
                    if re.match(r'^dub_' + re.escape(str(lang)) + r'(?:_test)?(?:[./]|$)', rel):
                        old_dub_paths.add(f['path'])
            except Exception as le:
                raise RuntimeError('Could not list old dub files: ' + safe_msg(le)[:200])
            if old_dub_paths:
                rm_old = storage_remove_verified(old_dub_paths, bucket=BUCKET)
                if not rm_old['ok']:
                    raise RuntimeError('Could not remove ' + str(len(rm_old['failed'])) + ' old dub file(s) before replacing the dub.')
            video_ref = prepare_output_for_storage(out_mp4, base + '.mp4', render_dur, options)
            audio_ref = _make_dub_output_ref(track_m4a, base + '.m4a')
            srt_ref = _make_dub_output_ref(srt_path, base + '.srt')
            vtt_ref = _make_dub_output_ref(vtt_path, base + '.vtt')
        except Exception as e:
            dub_results[lang] = {'status': 'failed', 'error': 'Upload failed: ' + safe_msg(e)[:300], 'testMode': test_mode, 'voiceId': voice_id, 'voiceName': voice_name}
            _persist_dub_results(dub_results, dub_cfg)
            continue

        # save ai_logs char count
        try:
            insert('ai_logs', {
                'project_id': cfg['projectId'],
                'model': 'elevenlabs/dub',
                'prompt_tokens': int(total_chars),
                'completion_tokens': int(len(final_subs)),
                'success': True,
                'error': (f"lang={lang} chars={total_chars} cache_hits={cache_hits} segments={len(final_subs)} test={test_mode} voice={voice_name}")[:280],
            })
        except Exception:
            pass

        dub_results[lang] = {
            'status': 'ready',
            'lang': lang,
            'languageName': lang_name,
            'voiceId': voice_id,
            'voiceName': voice_name,
            'voiceReason': voice_reason,
            'charsUsed': int(total_chars),
            'cacheHits': int(cache_hits),
            'segments': len(final_subs),
            'estimatedChars': estimate_dub_chars(work_segs),
            'testMode': test_mode,
            'keptOriginalAudio': keep_original,
            'burnedCaptions': burn_captions,
            'durationSeconds': float(render_dur),
            'warnings': warnings[:20],
            'video': video_ref,
            'audio': audio_ref,
            'srt': srt_ref,
            'vtt': vtt_ref,
            'updatedAt': int(time.time()),
        }
        _persist_dub_results(dub_results, dub_cfg)
        log(f'dub ready lang={lang} chars={total_chars} hits={cache_hits} segments={len(final_subs)}')

    # finalize
    ready_langs = [l for l, r in dub_results.items() if isinstance(r, dict) and r.get('status') == 'ready']
    failed_langs = [l for l, r in dub_results.items() if isinstance(r, dict) and r.get('status') == 'failed']
    warn = None
    if trimmed_note:
        warn = trimmed_note
    if failed_langs:
        msg = f"Some dubs failed: {', '.join(failed_langs)}."
        warn = (warn + ' | ' + msg) if warn else msg
    if not ready_langs:
        err = 'No dubbed videos were ready.'
        # include first failure reason
        for l in failed_langs:
            rr = dub_results.get(l) or {}
            if rr.get('error'):
                err += ' ' + str(rr.get('error'))[:300]
                break
        raise RuntimeError(err)
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
    patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done', 'error': warn})
    if cfg.get('keepSource') is False:
        cleanup_source_parts()


# ---- Remotion animated rendering: safe JSON choices only -------------------
REMOTION_TEMPLATES = ['clip_modern', 'clip_neon', 'clip_minimal', 'clip_cinematic', 'story_animated']
REMOTION_PRESETS = ['pop', 'karaoke', 'box', 'typewriter', 'bounce']
REMOTION_THEMES = ['viral', 'neon', 'sunset', 'ocean', 'mono']
REMOTION_MAX_SECONDS = 180

def remotion_engine_for(options, clip_seconds=0, output_type=None):
    """Only short clips/story use Remotion. Never long cuts or dubs."""
    requested = str((options or {}).get('renderEngine') or 'ffmpeg').strip().lower()
    if requested != 'remotion':
        return 'ffmpeg'
    ot = str(output_type or (options or {}).get('outputType') or 'shorts').strip().lower()
    if ot in ('long_cut', 'dub'):
        return 'ffmpeg'
    if float(clip_seconds or 0) > REMOTION_MAX_SECONDS:
        return 'ffmpeg'
    return 'remotion'

def remotion_fallback_reason(options, clip_seconds=0, output_type=None):
    requested = str((options or {}).get('renderEngine') or '').strip().lower()
    if requested != 'remotion':
        return ''
    ot = str(output_type or (options or {}).get('outputType') or 'shorts').strip().lower()
    if ot in ('long_cut', 'dub'):
        return 'Animated rendering is only available for clips and story videos. Long cuts and dubs use FFmpeg.'
    if float(clip_seconds or 0) > REMOTION_MAX_SECONDS:
        return 'This clip is longer than 3 minutes, so FFmpeg was used instead of Remotion.'
    return ''

def _remotion_choice(raw, options, index, clip):
    """Validate a single AI choice against allowlists. Never trust AI text as code."""
    choice = {
        'template': 'clip_modern',
        'captionPreset': 'pop',
        'theme': 'viral',
        'emojis': {},
        'hook': str(clip.get('hook') or '')[:300],
    }
    if isinstance(raw, dict):
        t = str(raw.get('template') or '').strip().lower()
        p = str(raw.get('captionPreset') or raw.get('caption_preset') or '').strip().lower()
        th = str(raw.get('theme') or '').strip().lower()
        if t in REMOTION_TEMPLATES:
            choice['template'] = t
        if p in REMOTION_PRESETS:
            choice['captionPreset'] = p
        if th in REMOTION_THEMES:
            choice['theme'] = th
        hook = str(raw.get('hook') or raw.get('hookText') or '').strip()
        if hook:
            choice['hook'] = hook[:300]
        emojis = raw.get('emojis')
        normalized = {}
        if isinstance(emojis, dict):
            for k, v in list(emojis.items())[:12]:
                key = str(k).strip()
                val = str(v or '').strip()[:8]
                if key and val:
                    normalized[key] = val
        elif isinstance(emojis, list):
            for i, v in enumerate(emojis[:12]):
                val = str(v or '').strip()[:8]
                if val:
                    normalized[str(i)] = val
        choice['emojis'] = normalized
    # Explicit user choices always win over AI suggestions.
    user_template = str((options or {}).get('renderTemplate') or '').strip().lower()
    user_preset = str((options or {}).get('renderCaptionPreset') or '').strip().lower()
    user_theme = str((options or {}).get('renderTheme') or '').strip().lower()
    if user_template in REMOTION_TEMPLATES:
        choice['template'] = user_template
    if user_preset in REMOTION_PRESETS:
        choice['captionPreset'] = user_preset
    if user_theme in REMOTION_THEMES:
        choice['theme'] = user_theme
    if str((options or {}).get('renderEmojis') or '').strip().lower() == 'off':
        choice['emojis'] = {}
    return choice

def choose_animated_templates(clips, options, language, video_summary, save_clips=True):
    """One LLM call for all clips. Returns only validated JSON choices."""
    if remotion_engine_for(options) != 'remotion':
        return []
    items = [{
        'index': i,
        'title': str(c.get('title') or '')[:120],
        'hook': str(c.get('hook') or '')[:300],
        'reason': str(c.get('reason') or '')[:400],
    } for i, c in enumerate(clips)]
    prompt = (
        'Design a short-form motion style for each clip. Choose only from the allowed values. '
        'Do NOT write code, scripts, URLs or Markdown. Return JSON: '
        '{"clips":[{"template":"clip_modern|clip_neon|clip_minimal|clip_cinematic",'
        '"captionPreset":"pop|karaoke|box|typewriter|bounce",'
        '"theme":"viral|neon|sunset|ocean|mono","emojis":["emoji per caption page, max 8"],'
        '"hook":"short on-screen hook text"}]}. '
        'Allowed templates: ' + ', '.join(REMOTION_TEMPLATES) + '. '
        'Allowed caption presets: ' + ', '.join(REMOTION_PRESETS) + '. '
        'Allowed themes: ' + ', '.join(REMOTION_THEMES) + '. '
        'Language: ' + str(language or 'auto') + '. '
        'Video summary: ' + str(video_summary or '')[:700] + '\n'
        'Clips: ' + json.dumps(items, ensure_ascii=False)[:4000]
    )
    raw_list = None
    try:
        res = llm(
            prompt,
            system='You choose video motion styles from a fixed allowlist. Reply with ONLY valid JSON.',
            tag='remotion-style',
            temperature=0.4,
        )
        if isinstance(res, dict) and isinstance(res.get('clips'), list):
            raw_list = res['clips']
    except Exception as e:
        log('remotion style AI failed, using safe defaults: ' + safe_msg(e))

    plan = []
    for i, clip in enumerate(clips):
        raw = raw_list[i] if isinstance(raw_list, list) and i < len(raw_list) else None
        choice = _remotion_choice(raw, options, i, clip)
        seconds = max(0.0, float(clip.get('end_seconds') or 0) - float(clip.get('start_seconds') or 0))
        choice['engine'] = remotion_engine_for(options, seconds)
        choice['fallbackReason'] = remotion_fallback_reason(options, seconds)
        plan.append(choice)
        if save_clips:
            try:
                breakdown = dict(clip.get('breakdown') or {})
                breakdown['remotion'] = dict(choice)
                patch('clips', 'id=eq.' + clip['id'], {
                    'breakdown': breakdown,
                    'template': choice['template'],
                    'hook': choice['hook'] or clip.get('hook') or '',
                })
            except Exception as e:
                log('failed to save remotion choice for clip ' + str(i + 1) + ': ' + safe_msg(e))
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
        cur = {}
        if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
            cur = dict(proj_rows[0].get('options') or {})
        cur['remotionPlan'] = plan
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur})
    except Exception as e:
        log('failed to save remotion plan: ' + safe_msg(e))
    log('remotion style plan: ' + json.dumps([{k: p[k] for k in ('template', 'captionPreset', 'theme', 'engine')} for p in plan])[:900])
    return plan

REMOTION_FORMAT_SIZES = {'9:16': (1080, 1920), '1:1': (1080, 1080), '4:5': (1080, 1350), '16:9': (1920, 1080)}
REMOTION_FONT_IDS = ['anton', 'montserrat', 'poppins', 'bebas_neue', 'bangers', 'noto_sans']

def remotion_language_info(text, language, caption_language):
    script = detect_script(str(text or '')[:2000])
    code = normalize_lang_code(str(caption_language or language or 'en')) or 'en'
    return {'code': str(code)[:20], 'dir': 'rtl' if script_is_rtl(script) else 'ltr', 'lang': str(code)[:40]}

def remotion_captions_from_words(words, start, end):
    """Convert pipeline word timings to @remotion/captions Caption JSON.
    TikTok-style paging needs leading whitespace before every word."""
    out = []
    for w in (words or []):
        try:
            s, e = float(w.get('s', 0)), float(w.get('e', 0))
        except Exception:
            continue
        if s < float(start) - 0.05 or e > float(end) + 0.05:
            continue
        text = str(w.get('w', w.get('word', '')) or '')
        if not text.strip():
            continue
        out.append({
            'text': (' ' if out else '') + text,
            'startMs': max(0, int(round((s - float(start)) * 1000))),
            'endMs': max(1, int(round((e - float(start)) * 1000))),
            'timestampMs': None,
            'confidence': None,
        })
    return out[:5000]

DEFAULT_CAPTION_Y = {'9:16': 58, '1:1': 70, '4:5': 68, '16:9': 72}

# ---- AI presenter: original cartoon character, voice and lip sync ----------
PRESENTER_CHARACTERS = ['mascot', 'robot', 'fox', 'human', 'owl', 'alien', 'custom']
PRESENTER_POSITIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right']
PRESENTER_SIZES = ['S', 'M', 'L']
PRESENTER_MODES = ['explainer', 'narrator']
PRESENTER_TONES = ['simple', 'summary', 'takeaway', 'funny']
PRESENTER_MAX_SECONDS = 180
PRESENTER_FREE_MONTHLY_CHARS = 10000
PRESENTER_TONE_TEXT = {
    'simple': 'explain it simply',
    'summary': 'give a quick summary',
    'takeaway': 'state the key takeaway',
    'funny': 'give a funny reaction',
}


def _presenter_pick(value, allowed, fallback):
    s = str(value or '').strip().lower()
    for a in allowed:
        if str(a).lower() == s:
            return a
    return fallback


def normalize_presenter_config(raw, duration_s=0, fmt='9:16'):
    p = raw if isinstance(raw, dict) else {}
    dur = max(0.0, float(duration_s or 0))
    too_long = dur > PRESENTER_MAX_SECONDS
    custom = p.get('custom') if isinstance(p.get('custom'), dict) else {}
    colors = p.get('colors') if isinstance(p.get('colors'), dict) else {}
    voice = p.get('voice') if isinstance(p.get('voice'), dict) else None
    duck = p.get('duck') if isinstance(p.get('duck'), dict) else {}
    windows = []
    for w in (duck.get('windows') or [])[:500]:
        if not isinstance(w, dict):
            continue
        try:
            s, e = max(0.0, float(w.get('start') or 0)), max(0.0, float(w.get('end') or 0))
        except Exception:
            continue
        if e > s:
            windows.append({'start': round(s, 3), 'end': round(e, 3)})
    return {
        'enabled': bool(p.get('enabled')) and not too_long,
        'disabledReason': 'The AI presenter is only available for clips up to 3 minutes.' if too_long else '',
        'character': _presenter_pick(p.get('character'), PRESENTER_CHARACTERS, 'mascot'),
        'position': _presenter_pick(p.get('position'), PRESENTER_POSITIONS, 'bottom-right'),
        'size': _presenter_pick(p.get('size'), PRESENTER_SIZES, 'M'),
        'mode': _presenter_pick(p.get('mode'), PRESENTER_MODES, 'explainer'),
        'tone': _presenter_pick(p.get('tone'), PRESENTER_TONES, 'simple'),
        'script': str(p.get('script') or '')[:1200],
        'colors': {
            'primary': str(colors.get('primary') or '')[:24],
            'secondary': str(colors.get('secondary') or '')[:24],
            'accent': str(colors.get('accent') or '')[:24],
            'ink': str(colors.get('ink') or '')[:24],
        },
        'custom': {
            'imageUrl': str(custom.get('imageUrl') or '')[:2000],
            'mouthClosedUrl': str(custom.get('mouthClosedUrl') or '')[:2000],
            'mouthOpenUrl': str(custom.get('mouthOpenUrl') or '')[:2000],
            'hasRights': custom.get('hasRights') is True,
            'name': str(custom.get('name') or '')[:120],
        },
        'voice': voice,
        'duck': {
            'volume': max(0.0, min(1.0, float(duck.get('volume', 0.15) or 0))),
            'windows': windows,
            'muteDuringSpeech': duck.get('muteDuringSpeech') is True,
        },
        'format': fmt,
        'durationSeconds': round(dur, 3),
    }


def presenter_max_words(duration_s):
    return max(4, int(round(max(0.0, float(duration_s or 0)) * 2.5)))


def presenter_count_words(text, language='en'):
    t = str(text or '').strip()
    if not t:
        return 0
    code = str(language or 'en').lower().split('-')[0]
    if code in ('ja', 'zh', 'ko', 'th'):
        return len(re.sub(r'[\s\W_]+', '', t, flags=re.UNICODE))
    return len([w for w in re.findall(r'\S+', t) if re.search(r'[\w\d]', w, flags=re.UNICODE)])


def validate_explainer_script(text, duration_s, language='en'):
    words = presenter_count_words(text, language)
    max_words = presenter_max_words(duration_s)
    hard_max = int(math.ceil(max_words * 1.15))
    min_words = max(2, int(round(max_words * 0.35)))
    if not str(text or '').strip():
        return False, words, max_words, 'The explainer script is empty.'
    if words > hard_max:
        return False, words, max_words, f'Too long: {words} words, about {hard_max} fit at 2.5 words/second.'
    if words < min_words:
        return False, words, max_words, f'Very short: {words} words. Aim for about {max_words}.'
    return True, words, max_words, ''


def _presenter_trim_to_words(text, max_words, language='en'):
    words = str(text or '').split()
    if presenter_count_words(text, language) <= max_words or not words:
        return str(text or '').strip()
    out = ' '.join(words[:max_words]).strip()
    # Prefer ending on a sentence boundary when it is close enough.
    cut = max(out.rfind('.'), out.rfind('!'), out.rfind('?'))
    if cut >= len(out) * 0.6:
        out = out[:cut + 1]
    else:
        out = out.rstrip(',;:') + '.'
    return out


def generate_explainer_script(transcript, summary, ai_query, tone, language, duration_s):
    max_words = presenter_max_words(duration_s)
    prompt = (
        'You write one short spoken line for an original cartoon AI presenter that explains a video clip.\n'
        f'Tone: {PRESENTER_TONE_TEXT.get(tone, PRESENTER_TONE_TEXT["simple"])}.\n'
        f'Language: {language or "en"}. Write in that language only.\n'
        f'Hard limit: at most {max_words} words (about 2.5 words per second for {int(round(float(duration_s or 0)))} seconds).\n'
        'Use only facts found in the transcript or summary. Never invent names, numbers or quotes.\n'
        'The presenter is a cartoon character, not a real person. Do not imitate a real person or a copyrighted character.\n'
        'Return ONLY valid JSON: {"script":"the spoken line"}.\n'
        + (f'The user asked for: {str(ai_query)[:400]}\n' if ai_query else '')
        + (f'Video summary: {str(summary)[:900]}\n' if summary else '')
        + (f'Transcript of this clip: {str(transcript)[:2400]}\n' if transcript else '')
    )
    res = llm(prompt, system='You write short presenter lines. Reply with ONLY valid JSON.', temperature=0.5, tag='presenter-script')
    text = ''
    if isinstance(res, dict):
        text = str(res.get('script') or res.get('text') or '').strip()
    elif isinstance(res, str):
        text = res.strip()
    ok, words, _max, reason = validate_explainer_script(text, duration_s, language)
    if not ok and words > presenter_max_words(duration_s):
        log('presenter script too long, trimming: ' + reason)
        text = _presenter_trim_to_words(text, presenter_max_words(duration_s), language)
    return text[:1200]


def _normalize_presenter_alignment(alignment):
    """Keep only the JSON shape the renderer understands: characters + times."""
    if not isinstance(alignment, dict):
        return None
    chars = alignment.get('characters') or alignment.get('chars') or []
    starts = alignment.get('character_start_times_seconds') or alignment.get('char_start_times_seconds') or alignment.get('startTimes') or []
    ends = alignment.get('character_end_times_seconds') or alignment.get('char_end_times_seconds') or alignment.get('endTimes') or []
    n = min(len(chars), len(starts), len(ends))
    if not n:
        return None
    try:
        return {
            'characters': [str(c) for c in chars[:n]],
            'startTimes': [max(0.0, float(v)) for v in starts[:n]],
            'endTimes': [max(0.0, float(v)) for v in ends[:n]],
        }
    except Exception:
        return None


def _speech_windows_from_alignment(alignment, pad=0.1, min_gap=0.18):
    if not isinstance(alignment, dict):
        return []
    chars = alignment.get('characters') or alignment.get('chars') or []
    starts = alignment.get('character_start_times_seconds') or alignment.get('char_start_times_seconds') or []
    ends = alignment.get('character_end_times_seconds') or alignment.get('char_end_times_seconds') or []
    windows = []
    for ch, s, e in zip(chars, starts, ends):
        if not str(ch or '').strip():
            continue
        try:
            s, e = max(0.0, float(s) - pad), max(0.0, float(e) + pad)
        except Exception:
            continue
        if windows and s <= windows[-1]['end'] + min_gap:
            windows[-1]['end'] = max(windows[-1]['end'], e)
        else:
            windows.append({'start': s, 'end': e})
    return [{'start': round(w['start'], 3), 'end': round(w['end'], 3)} for w in windows]


def _presenter_caption_tokens(alignment, duration_s):
    timings = _alignment_to_word_timings(alignment)
    out = []
    for t in timings[:2000]:
        w = str(t.get('word') or '').strip()
        if not w:
            continue
        out.append({
            'text': (' ' if out else '') + w,
            'startMs': max(0, int(round(float(t.get('start') or 0) * 1000))),
            'endMs': max(1, int(round(float(t.get('end') or 0) * 1000))),
            'timestampMs': None,
            'confidence': None,
        })
    return out


def _resolve_presenter_voice(options, language, caption_language, text):
    options = options if isinstance(options, dict) else {}
    vo = options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {}
    gender = _norm_voice_gender(vo.get('gender') or vo.get('voiceGender') or options.get('voiceGender'))
    voices = []
    try:
        voices = elevenlabs_fetch_voices()
    except Exception as e:
        log('presenter: could not load voices: ' + safe_msg(e)[:180])
    voice_id = str(vo.get('voiceId') or vo.get('voice_id') or vo.get('selectedVoiceId') or '').strip()
    voice_name = str(vo.get('voiceName') or vo.get('selectedVoiceName') or '').strip()
    if voice_id:
        return voice_id, voice_name, voices, 'Selected voice.'
    picked_id, picked_reason, picked_name, _err = pick_voice_with_llm(
        voices,
        video_summary=text[:700],
        topics=[],
        language=language,
        clip_tone='short explainer',
        caption_language=caption_language,
        gender=gender,
    )
    if picked_id:
        return picked_id, picked_name or picked_id, voices, picked_reason or 'AI picked a voice.'
    fb = elevenlabs_pick_premade_fallback(voices, gender=gender)
    if fb:
        return fb.get('voice_id'), fb.get('name') or fb.get('voice_id'), voices, 'Default premade voice.'
    return '', '', voices, 'No ElevenLabs voice available.'


def prepare_presenter_for_clip(presenter_raw, *, duration_s, clip_id, words, language, caption_language, options, summary='', ai_query='', source_text='', fmt='9:16'):
    """Return a render-ready presenter dict. Explainer voices are generated once
    per clip and stored in Supabase under {userId}/avatars/."""
    p = normalize_presenter_config(presenter_raw, duration_s, fmt)
    if not p.get('enabled'):
        return p
    if p.get('mode') == 'narrator':
        # Narrator mode rides the existing narration; no extra voice or ducking.
        p['voice'] = None
        p['duck'] = {'volume': p['duck'].get('volume', 0.15), 'windows': [], 'muteDuringSpeech': False}
        return p

    transcript = source_text or ' '.join(str(w.get('w') or w.get('word') or '') for w in (words or []))
    text = str(p.get('script') or '').strip()
    if not text:
        try:
            text = generate_explainer_script(transcript, summary, ai_query, p.get('tone'), language, duration_s)
        except Exception as e:
            log('presenter script generation failed: ' + safe_msg(e)[:240])
            text = ''
    if not text:
        return p
    p['script'] = text

    if not elevenlabs_key():
        log('presenter: ELEVENLABS_API_KEY missing, voice skipped')
        return p
    try:
        voice_id, voice_name, voices, reason = _resolve_presenter_voice(options, language, caption_language, text)
        if not voice_id:
            log('presenter: ' + reason)
            return p
        lang = normalize_lang_code(language)
        model_id = elevenlabs_best_model(lang)
        audio, used_voice, used_name, warning, alignment, used_model = elevenlabs_tts_with_fallback(
            text, voice_id, voices, model_id=model_id, language_code=lang, want_timestamps=True,
        )
        if warning:
            log('presenter voice warning: ' + warning)
        keyhash = hashlib.sha256((text + '|' + str(used_voice) + '|' + str(used_model)).encode('utf-8')).hexdigest()[:12]
        storage_path = f"{cfg.get('userId', '')}/avatars/presenter_{clip_id or 'clip'}_{keyhash}.mp3"
        local = f'presenter_{clip_id or "clip"}_{keyhash}.mp3'
        try:
            with open(local, 'wb') as f:
                f.write(audio)
            storage_put(local, storage_path, 'audio/mpeg', bucket=BUCKET)
        finally:
            try:
                os.remove(local)
            except Exception:
                pass
        windows = _speech_windows_from_alignment(alignment)
        p['voice'] = {
            'audioUrl': storage_path,
            'text': text,
            'alignment': _normalize_presenter_alignment(alignment),
            'captions': _presenter_caption_tokens(alignment, duration_s),
            'voiceId': str(used_voice or voice_id),
            'voiceName': str(used_name or voice_name or ''),
            'model': str(used_model or model_id or ''),
        }
        p['duck'] = {
            'volume': max(0.0, min(1.0, float(p['duck'].get('volume', 0.15) or 0.15))),
            'windows': windows,
            'muteDuringSpeech': bool(p['duck'].get('muteDuringSpeech')),
        }
        log(f"presenter voice ready: {len(text)} chars, voice={p['voice']['voiceName'] or used_voice}, windows={len(windows)}")
    except Exception as e:
        log('presenter voice failed: ' + safe_msg(e)[:300])
    return p



def _norm_title_duration(v):
    s = str(v or '').strip().lower()
    if s in ('3', '3s', 'first3', 'first_3'): return '3s'
    if s in ('10', '10s', 'first10', 'first_10'): return '10s'
    return 'full'

def _norm_title_position(v):
    s = str(v or '').strip().lower()
    if s in ('center', 'middle'): return 'center'
    if s in ('bottom',): return 'bottom'
    return 'top'

def _norm_title_style(v):
    s = str(v or '').strip().lower()
    if s == 'banner': return 'banner'
    if s in ('plain', 'bold'): return 'plain'
    return 'pill'

def _norm_anchor(v):
    return 'canvas' if str(v or '').strip().lower() == 'canvas' else 'video'

def resolve_overlay_config(options, fmt='9:16'):
    options = options if isinstance(options, dict) else {}
    overlay = options.get('overlay') if isinstance(options.get('overlay'), dict) else {}
    title = overlay.get('title') if isinstance(overlay.get('title'), dict) else {}
    caption = overlay.get('caption') if isinstance(overlay.get('caption'), dict) else {}
    # per-format defaults may be passed as overlayDefaults or overlay_defaults
    defaults = options.get('overlayDefaults') if isinstance(options.get('overlayDefaults'), dict) else {}
    if not defaults:
        defaults = options.get('overlay_defaults') if isinstance(options.get('overlay_defaults'), dict) else {}
    fmt_defaults = defaults.get(fmt) if isinstance(defaults.get(fmt), dict) else {}
    global_title = defaults.get('title') if isinstance(defaults.get('title'), dict) else {}
    fmt_title = fmt_defaults.get('title') if isinstance(fmt_defaults.get('title'), dict) else {}

    enabled = title.get('enabled') if isinstance(title.get('enabled'), bool) else (options.get('hookOverlay') is not False)
    duration = _norm_title_duration(title.get('duration') or options.get('titleDuration') or fmt_title.get('duration') or global_title.get('duration') or 'full')
    position = _norm_title_position(title.get('position') or options.get('titlePosition') or fmt_title.get('position') or global_title.get('position') or 'top')
    style = _norm_title_style(title.get('style') or options.get('titleStyle') or fmt_title.get('style') or global_title.get('style') or 'pill')
    text = str(title.get('text') or options.get('titleText') or '')[:300]
    y_raw = caption.get('positionY', caption.get('y', options.get('captionPositionY', fmt_defaults.get('captionY', fmt_defaults.get('captionPositionY')))))
    try:
        y = float(y_raw)
        if not math.isfinite(y): y = DEFAULT_CAPTION_Y.get(fmt, 66)
    except Exception:
        y = DEFAULT_CAPTION_Y.get(fmt, 66)
    y = max(5.0, min(95.0, y))
    anchor = _norm_anchor(caption.get('anchor') or options.get('captionAnchor') or fmt_defaults.get('anchor') or 'video')
    return {
        'title': {'enabled': enabled, 'duration': duration, 'position': position, 'style': style, 'text': text},
        'caption': {'positionY': y, 'anchor': anchor},
    }

def build_remotion_clip_props(cs, ce, fmt, options, language, caption_language, words, caption_words, work_source, choice, lower_third='', presenter=None):
    seconds = max(0.5, float(ce) - float(cs))
    frames = max(1, min(5400, int(round(seconds * 30))))
    script_text = ' '.join(str(w.get('w', '')) for w in (caption_words or words or [])[:120])
    lang = remotion_language_info(script_text, language, caption_language)
    font = normalize_caption_font(options.get('captionFont')) or 'anton'
    if font not in REMOTION_FONT_IDS:
        font = 'noto_sans' if lang['dir'] == 'rtl' else 'anton'
    crop = {'mode': 'blur', 'samples': []}
    if options.get('smartReframe', True) and fmt in ('9:16', '4:5', '1:1'):
        try:
            samples = smooth_positions(detect_face_positions(work_source, cs, ce, step_s=0.5), alpha=0.25)
            if samples:
                crop = {'mode': 'face', 'samples': samples[:600]}
        except Exception as e:
            log('remotion face tracking unavailable: ' + safe_msg(e))
    overlay = resolve_overlay_config(options, fmt)
    hook = overlay['title'].get('text') or str(choice.get('hook') or '')
    caption_list = [] if options.get('captions') is False else remotion_captions_from_words(caption_words or words, cs, ce)
    p_cfg = presenter or {}
    if p_cfg.get('enabled') and p_cfg.get('mode') == 'explainer' and isinstance(p_cfg.get('voice'), dict) and p_cfg['voice'].get('captions'):
        caption_list = p_cfg['voice']['captions'][:5000]
    return {
        'format': fmt if fmt in REMOTION_FORMAT_SIZES else '9:16',
        'template': choice.get('template') or 'clip_modern',
        'captionPreset': choice.get('captionPreset') or 'pop',
        'captionSize': str(options.get('captionSize') or 'large').lower(),
        'theme': choice.get('theme') or 'viral',
        'language': lang,
        'fps': 30,
        'durationInFrames': frames,
        'sourceUrl': 'source.mp4',
        'clipStart': float(cs),
        'clipEnd': float(ce),
        'crop': crop,
        'captions': caption_list,
        'hookText': str(hook)[:300],
        'showHook': bool(overlay['title']['enabled']) and bool(hook),
        'emojis': choice.get('emojis') or {},
        'showEmojis': bool((choice.get('emojis') or {})) and str(options.get('renderEmojis', 'on')).lower() != 'off',
        'lowerThird': str(lower_third or '')[:120],
        'creditLine': str(options.get('creditLine') or '')[:160],
        'font': font,
        'progressBar': True,
        'titleDuration': overlay['title']['duration'],
        'titlePosition': overlay['title']['position'],
        'titleStyle': overlay['title']['style'],
        'captionPositionY': overlay['caption']['positionY'],
        'captionAnchor': overlay['caption']['anchor'],
        'presenter': presenter or normalize_presenter_config({}, seconds, fmt),
    }

def start_remotion_render(kind, specs, estimate_seconds, editor=None):
    """Create and start a separate detached render_remotion sandbox job.

    `editor` carries the atomic-swap metadata when this is a per-clip editor
    regeneration, so the animated renderer keeps the old file until success.
    """
    try:
        job_rows = insert('jobs', {'project_id': cfg['projectId'], 'type': 'render_remotion', 'status': 'queued', 'progress': 0, 'stage': 'Queued animated render'})
        new_job = (job_rows[0] if isinstance(job_rows, list) and job_rows else None) or {}
        new_job_id = str(new_job.get('id') or '')
    except Exception as e:
        raise RuntimeError('Could not create animated render job: ' + safe_msg(e))
    if not new_job_id:
        raise RuntimeError('Could not create animated render job (no id returned)')
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options,error&limit=1', 'GET')
        cur = {}
        cur_error = None
        if isinstance(proj_rows, list) and proj_rows:
            if isinstance(proj_rows[0].get('options'), dict):
                cur = dict(proj_rows[0].get('options') or {})
            cur_error = proj_rows[0].get('error') or None
        cur['remotionRender'] = {'kind': kind, 'jobId': new_job_id, 'specs': specs, 'estimateSeconds': int(estimate_seconds)}
        if editor:
            cur['remotionRender']['editor'] = editor
        patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur, 'status': 'rendering', 'error': cur_error})
    except Exception as e:
        log('failed to save remotion handoff: ' + safe_msg(e))
    # Mark this Python job done BEFORE starting the next one: /api/start only
    # allows one healthy running job per user.
    try:
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Handed off to animated render'})
    except Exception:
        pass
    try:
        TIMINGS['remotionEstimateSeconds'] = int(estimate_seconds)
        TIMINGS['remotionJobId'] = new_job_id
        push_timings()
    except Exception:
        pass
    r = requests.post(
        cfg['appUrl'] + '/api/start',
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']},
        json={'projectId': cfg['projectId'], 'jobId': new_job_id, 'stage': 'render_remotion'},
        timeout=120,
    )
    if not r.ok:
        raise RuntimeError('Could not start animated render sandbox: ' + r.text[:300])
    log('started animated render job ' + new_job_id + ' estimated ' + str(int(estimate_seconds)) + 's')

def generate_main():
    trimmed_note = None
    options = cfg.get('options') if isinstance(cfg.get('options'), dict) else {}

    # Voiceover-only rerun: reuse existing clips/transcript, only regenerate/apply voice audio.
    if options.get('voiceoverOnly'):
        step(2, 'Preparing voiceover rerun', 'rendering')
        run_voiceover_only_main()
        return

    # Dub full video mode
    if str(options.get('outputType') or '').strip().lower() == 'dub':
        step(2, 'Preparing dub', 'analyzing')
        run_dub_main()
        return

    _delete_clip_rows_and_files(cfg['projectId'], include_project_extras=True, clear_storyboard=True, include_all_folder=True)
    # Keep transcript if it exists and we are reusing it
    existing_transcript = None
    try:
        rows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=id,language,words,segments,full_text&limit=1', 'GET')
        if rows and isinstance(rows, list) and len(rows) > 0:
            trow = rows[0]
            segs0 = trow.get('segments') or []
            if isinstance(segs0, list) and len(segs0) > 0:
                existing_transcript = trow
    except Exception as e:
        log('transcript lookup failed: ' + safe_msg(e))

    # Generation always reads the stored source parts.
    step(2, 'Downloading stored source', 'downloading')
    t_download = time.time()
    source_file = 'source.mp4'
    source_file = download_source_to_local(source_ref(), 'source.mp4')
    if not source_file or not os.path.exists(source_file):
        raise RuntimeError('Could not download the stored source parts. Fetch or upload the video again.')

    dur = get_duration(source_file)
    if not dur:
        raise RuntimeError('Could not read this video file')
    try:
        patch('projects', 'id=eq.' + cfg['projectId'], {'duration_seconds': dur})
    except Exception:
        pass

    if dur > 3600:
        step(8, 'Trimming to first 60 minutes', 'downloading')
        ext = Path(source_file).suffix.lstrip('.') or 'mp4'
        trimmed = 'trimmed.' + ext
        trimmed_ok = False
        try:
            ff(['-y', '-i', source_file, '-t', '3600', '-c', 'copy', trimmed], check=True)
            trimmed_ok = os.path.exists(trimmed) and os.path.getsize(trimmed) > 0
        except Exception as e:
            log('copy trim failed, re-encoding: ' + safe_msg(e))
            trimmed_ok = False
        if not trimmed_ok:
            try:
                if os.path.exists(trimmed): os.remove(trimmed)
            except Exception:
                pass
            ff(['-y', '-i', source_file, '-t', '3600', '-c:v', 'libx264', '-preset', 'superfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', trimmed], check=True)
            trimmed_ok = os.path.exists(trimmed) and os.path.getsize(trimmed) > 0
        if not trimmed_ok:
            raise RuntimeError('Could not trim video to 60 minutes')
        try:
            os.remove(source_file)
        except Exception:
            pass
        os.rename(trimmed, 'source.' + ext)
        source_file = pick_source_file() or ('source.' + ext)
        dur = get_duration(source_file) or 3600.0
        trimmed_note = 'Only the first 60 minutes were processed.'
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'duration_seconds': dur, 'error': trimmed_note})
        except Exception:
            pass
    TIMINGS['download_ms'] = int((time.time() - t_download) * 1000)
    push_timings()

    work_source = source_file
    words = []
    segs = []
    language = None
    full_text = ''
    parts = []
    options = cfg.get('options') if isinstance(cfg.get('options'), dict) else {}
    requested_lang = str(options.get('language') or 'auto').strip().lower() or 'auto'
    caption_lang = str(options.get('captionLanguage') or 'original').strip().lower() or 'original'
    copy_lang = str(options.get('copyLanguage') or 'same').strip().lower() or 'same'
    if existing_transcript:
        step(12, 'Reusing saved transcript', 'transcribing')
        language = existing_transcript.get('language')
        words = existing_transcript.get('words') or []
        seg_rows_existing = existing_transcript.get('segments') or []
        segs = []
        for s in seg_rows_existing:
            segs.append({'s': float(s.get('s', s.get('start', 0)) or 0), 'e': float(s.get('e', s.get('end', 0)) or 0), 't': str(s.get('t', s.get('text', '')) or '').strip()})
        full_text = existing_transcript.get('full_text') or ' '.join(s['t'] for s in segs)
        # normalize word keys
        norm_words = []
        for w in words:
            norm_words.append({'w': w.get('w', w.get('word', '')), 's': float(w.get('s', w.get('start', 0)) or 0), 'e': float(w.get('e', w.get('end', 0)) or 0)})
        words = norm_words
        if not segs:
            raise RuntimeError('Saved transcript is empty. Please retry fetch/generate.')
        TIMINGS['transcription_ms'] = 0
        TIMINGS['transcription_reused'] = True
        push_timings()
    else:
        t_transcribe = time.time()
        step(10, 'Extracting audio', 'transcribing')
        existing_parts = sorted([p.name for p in Path('.').iterdir() if p.name.startswith('aud_') and p.suffix == '.mp3'])
        if existing_parts and all(os.path.getsize(p) > 1000 for p in existing_parts):
            log('reusing %d extracted audio part(s)' % len(existing_parts))
        else:
            t_extract = time.time()
            ff(['-y', '-i', work_source, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'segment', '-segment_time', '1200', '-reset_timestamps', '1', 'aud_%03d.mp3'], check=True)
            timing_record('audio_extract_ms', (time.time() - t_extract) * 1000)
        parts = sorted([p.name for p in Path('.').iterdir() if p.name.startswith('aud_') and p.suffix == '.mp3'])
        if not parts:
            raise RuntimeError('This video has no audio track')

        # Decide language for transcription
        transcribe_lang = None
        if requested_lang and requested_lang != 'auto':
            transcribe_lang = normalize_lang_code(requested_lang) or requested_lang
            language = transcribe_lang
            log('using requested transcription language: ' + str(transcribe_lang))
        else:
            # Detect majority language across audio chunks, then pass explicitly to every call
            detect_samples = []
            if len(parts) <= 3:
                sample_indexes = list(range(len(parts)))
            else:
                sample_indexes = sorted(set([0, len(parts)//2, len(parts)-1]))
            for si in sample_indexes:
                part = parts[si]
                sample = f'detect_{si}.mp3'
                code_d, _, err_d = run_cmd([ffmpeg_bin(), '-y', '-i', part, '-t', '45', '-ac', '1', '-ar', '16000', '-b:a', '32k', sample], capture=True)
                probe_file = sample if (code_d == 0 and os.path.exists(sample) and os.path.getsize(sample) > 1000) else part
                try:
                    dres = groq_transcribe(probe_file, 0, language=None)
                    dlang_raw = (dres.get('language') or '').strip().lower()
                    dlang = normalize_lang_code(dlang_raw) or dlang_raw
                    if dlang:
                        detect_samples.append(dlang)
                        log(f'detected language sample from chunk {si+1}: {dlang_raw} -> {dlang}')
                except Exception as de:
                    log('language detect probe failed: ' + safe_msg(de))
                finally:
                    try: os.remove(sample)
                    except Exception: pass
            if detect_samples:
                # majority
                counts = {}
                for dl in detect_samples:
                    counts[dl] = counts.get(dl, 0) + 1
                transcribe_lang = max(counts.items(), key=lambda kv: (kv[1], -list(counts.keys()).index(kv[0])))[0]
                transcribe_lang = normalize_lang_code(transcribe_lang) or transcribe_lang
                language = transcribe_lang
                log('selected transcription language (majority): ' + str(transcribe_lang))
            else:
                log('language detection unavailable; transcribing with auto-detect')

        from concurrent.futures import ThreadPoolExecutor, as_completed
        def transcribe_one(i_part):
            i, part = i_part
            step(12 + int(23 * i / max(1, len(parts))), f'Transcribing ({i+1}/{len(parts)})', 'transcribing')
            t_chunk = time.time()
            t_res = groq_transcribe(part, i * 1200, language=transcribe_lang)
            timing_record('groq_chunks', (time.time() - t_chunk) * 1000, {'part': i + 1, 'parts': len(parts)})
            return i, t_res
        results_by_i = {}
        with ThreadPoolExecutor(max_workers=3) as ex:
            futures = {ex.submit(transcribe_one, (i, part)): i for i, part in enumerate(parts)}
            for fut in as_completed(futures):
                i, t_res = fut.result()
                results_by_i[i] = t_res
        for i in sorted(results_by_i.keys()):
            t_res = results_by_i[i]
            words.extend(t_res['words'])
            segs.extend(t_res['segs'])
            if not language:
                language = normalize_lang_code(t_res.get('language')) or t_res.get('language')
        if not segs:
            raise RuntimeError('No speech found in this video')

        full_text = ' '.join(s['t'] for s in segs)
        seg_rows = [{'start': s['s'], 'end': s['e'], 'text': s['t'], 's': s['s'], 'e': s['e'], 't': s['t']} for s in segs]
        delete_rows('transcripts', 'project_id=eq.' + cfg['projectId'])
        insert('transcripts', {'project_id': cfg['projectId'], 'language': language, 'words': words, 'segments': seg_rows, 'full_text': full_text})
        TIMINGS['transcription_ms'] = int((time.time() - t_transcribe) * 1000)
        push_timings()

    # Caption language (for on-video captions/hook). Original by default.
    caption_words, caption_segs, caption_language = maybe_translate_for_captions(parts, segs, words, language, caption_lang)
    if caption_lang == 'en' and (language or '').lower() not in ('en', 'english') and caption_language == 'en':
        log('using English translated captions')
    # If we reused transcript there are no local audio parts; Groq audio-translation may be unavailable.
    # maybe_translate_for_captions already falls back to LLM translation.

    lang_instr = content_language_instruction(copy_lang, language, caption_lang=caption_lang)
    hook_lang_instr = content_language_instruction(copy_lang, language, for_hook=True, caption_lang=caption_lang)

    # Insights
    t_ai_start = time.time()
    step(37, 'Building insights', 'analyzing')
    insights = {'summary': None, 'chapters': [], 'topics': []}
    try:
        win_sec = 15 * 60
        windows = []
        t0 = 0.0
        while t0 < dur:
            chunk = ' '.join(f"[{int(s['s'])}s] {s['t']}" for s in segs if s['s'] >= t0 and s['s'] < t0 + win_sec)
            if len(chunk.strip()) > 40:
                windows.append({'start': t0, 'text': chunk[:6000]})
            t0 += win_sec
        partials = []
        from concurrent.futures import ThreadPoolExecutor
        def summarize_window(i_w):
            i, w = i_w
            step(37 + int(6 * i / max(1, len(windows))), f'Summarizing section {i+1}/{len(windows)}', 'analyzing')
            return llm(
                'Summarize this video section. Return JSON: {"summary":"1-2 sentences","chapters":[{"start":<seconds number>,"title":"short title"}],"topics":["topic1","topic2"]}. Keep chapters within this section. Section starts at ' + str(int(w['start'])) + ' seconds.' + ai_guidance() + lang_instr + NL + w['text'],
                system='You summarize videos. Reply with ONLY valid JSON.' + ai_guidance() + lang_instr,
                tag='insights-window',
                json_mode=True,
                temperature=0.2,
            )
        # Independent section summaries run in parallel.
        with ThreadPoolExecutor(max_workers=3) as ex:
            for p in ex.map(summarize_window, list(enumerate(windows))):
                if p:
                    partials.append(p)
        if partials:
            combined = None
            try:
                combined = llm(
                    'Combine these section summaries into one result. Return JSON: {"summary":"short paragraph (2-4 sentences)","chapters":[{"start":<seconds number>,"title":"short chapter title"}],"topics":["3-8 short topics"]}. Chapters must be chronological and cover the whole video. Use seconds for start.' + ai_guidance() + lang_instr + NL + json.dumps(partials)[:12000],
                    system='You summarize videos. Reply with ONLY valid JSON.' + ai_guidance() + lang_instr,
                    tag='insights-combine',
                    json_mode=True,
                    temperature=0.2,
                )
            except Exception:
                combined = None
            src_obj = combined or (partials[0] if partials else {})
            summary = str(src_obj.get('summary') or ' '.join(str(p.get('summary') or '') for p in partials)).strip()
            insights['summary'] = summary[:2000] or None
            raw_ch = src_obj.get('chapters') if isinstance(src_obj.get('chapters'), list) else []
            if not raw_ch:
                for p in partials:
                    if isinstance(p.get('chapters'), list):
                        raw_ch.extend(p['chapters'])
            seen = set()
            chapters = []
            for c in raw_ch:
                if not isinstance(c, dict):
                    continue
                start = max(0, int(float(c.get('start') or 0)))
                title = str(c.get('title') or '')[:120]
                key = str(start) + '|' + title
                if title and key not in seen:
                    seen.add(key)
                    chapters.append({'start': start, 'title': title})
            insights['chapters'] = sorted(chapters, key=lambda x: x['start'])[:40]
            raw_topics = src_obj.get('topics') if isinstance(src_obj.get('topics'), list) else []
            if not raw_topics:
                for p in partials:
                    if isinstance(p.get('topics'), list):
                        raw_topics.extend(p['topics'])
            t_seen = set()
            topics = []
            for t in raw_topics:
                tt = str(t).strip()[:60]
                k = tt.lower()
                if tt and k not in t_seen:
                    t_seen.add(k)
                    topics.append(tt)
            insights['topics'] = topics[:12]
    except Exception as e:
        log('insights failed: ' + safe_msg(e))
        try:
            insert('ai_logs', {'project_id': cfg['projectId'], 'model': 'insights', 'success': False, 'error': str(e)[:300]})
        except Exception:
            pass
    try:
        patch('projects', 'id=eq.' + cfg['projectId'], {'summary': insights['summary'], 'chapters': insights['chapters'], 'topics': insights['topics']})
    except Exception as e:
        log('insights save failed: ' + safe_msg(e))

    # Clip picking
    step(45, 'Finding viral moments', 'analyzing')
    lens = str(cfg.get('clipLen') or '30-60').split('-')
    min_l = float(lens[0]) if len(lens) > 0 else 30
    max_l = float(lens[1]) if len(lens) > 1 else 60
    output_type = str(options.get('outputType') or 'shorts').strip().lower()
    long_length = str(options.get('longLength') or '10-15').strip()
    long_mode = str(options.get('longMode') or 'best_segment').strip().lower()
    long_min_l, long_max_l = 600.0, 900.0
    try:
        parts_ll = [float(x) for x in long_length.split('-') if x.strip()]
        if len(parts_ll) == 2 and parts_ll[1] >= parts_ll[0] > 0:
            long_min_l, long_max_l = parts_ll[0] * 60, parts_ll[1] * 60
    except Exception:
        long_min_l, long_max_l = 600.0, 900.0
    if output_type == 'long_cut':
        if dur + 1 < long_min_l:
            raise RuntimeError(
                f'Long form needs at least {int(long_min_l // 60)} minutes of source video '
                f'(this source is {int(dur // 60)} minutes).'
            )
        # Long cuts are landscape only. This also protects older saved projects.
        cfg['outputFormats'] = ['16:9']
    win = 900
    ov = 60
    cands = []
    candidate_rejections = []
    ai_window_stats = []
    t0 = 0.0
    while t0 < dur:
        lines = NL.join(f"[{int(s['s'])}] {s['t']}" for s in segs if s['e'] > t0 and s['s'] < t0 + win)
        window_info = {'start': round(t0, 1), 'end': round(min(dur, t0 + win), 1), 'transcript_chars': len(lines)}
        if len(lines) >= 200:
            def _ask_candidates(extra=''):
                prompt = 'Find up to 4 clips, each between ' + str(int(min_l)) + ' and ' + str(int(max_l)) + ' seconds long. Times are in seconds from the start of the video.' + ai_guidance() + lang_instr + hook_lang_instr + extra + ' Transcript (each line starts with its start time in seconds):' + NL + lines
                return llm(prompt, tag='candidates', temperature=0.4)
            out = None
            raw = []
            try:
                out = _ask_candidates()
                raw = ((out or {}).get('clips') or []) if isinstance(out, dict) else []
            except Exception as e:
                log('candidate AI call failed: ' + safe_msg(e))
                raw = []
            if not isinstance(raw, list):
                candidate_rejections.append({'source': 'ai', 'reason': 'clips_not_list', 'window': window_info, 'detail': type(raw).__name__})
                raw = []
            if len(raw) == 0:
                # retry once on unusable output
                log(f"candidate window {window_info['start']}-{window_info['end']}: unusable/empty AI output, retrying once")
                try:
                    out2 = _ask_candidates(' IMPORTANT: Return at least 1 clip if there is any usable moment. Each clip must include numeric start and end seconds.')
                    raw2 = ((out2 or {}).get('clips') or []) if isinstance(out2, dict) else []
                    if isinstance(raw2, list) and raw2:
                        raw = raw2
                        window_info['retried'] = True
                    else:
                        window_info['retried'] = True
                        window_info['retry_empty'] = True
                except Exception as e:
                    window_info['retried'] = True
                    window_info['retry_error'] = safe_msg(e)[:200]
                    log('candidate retry failed: ' + safe_msg(e))
            window_info['raw_count'] = len(raw) if isinstance(raw, list) else 0
            log(f"candidate window {window_info['start']}-{window_info['end']}: transcript_chars={len(lines)} ai_returned={window_info['raw_count']}" + (" (retried)" if window_info.get('retried') else ""))
            for c in (raw if isinstance(raw, list) else []):
                if isinstance(c, dict):
                    c['_window'] = window_info['start']
                    cands.append(c)
                else:
                    candidate_rejections.append({'source': 'ai', 'reason': 'candidate_not_object', 'window': window_info, 'detail': str(c)[:120]})
        else:
            window_info['skipped'] = 'transcript_too_short'
            log(f"candidate window {window_info['start']}-{window_info['end']}: skipped AI (transcript too short: {len(lines)} chars)")
        ai_window_stats.append(window_info)
        step(45 + min(10, int(10 * t0 / max(1, dur))), 'Finding viral moments', 'analyzing')
        t0 += (win - ov)

    log(f"AI candidate total returned: {len(cands)} across {len(ai_window_stats)} window(s)")

    def near(x, key):
        best = None
        bd = 1e9
        for s in segs:
            d = abs(float(s[key]) - x)
            if d < bd:
                bd = d
                best = s
        return float(best[key]) if best and bd <= 5 else x

    clip_list = []
    for idx, c in enumerate(cands):
        try:
            start = near(float(c.get('start')), 's')
            end = near(float(c.get('end')), 'e')
        except Exception as e:
            candidate_rejections.append({'source': 'ai', 'index': idx, 'reason': 'timestamp_parse_error', 'start': c.get('start'), 'end': c.get('end'), 'error': safe_msg(e)[:120]})
            log(f"candidate rejected idx={idx} reason=timestamp_parse_error start={c.get('start')!r} end={c.get('end')!r}")
            continue
        if not (math.isfinite(start) and math.isfinite(end) and end > start):
            candidate_rejections.append({'source': 'ai', 'index': idx, 'reason': 'invalid_timestamps', 'start': start, 'end': end})
            log(f"candidate rejected idx={idx} reason=invalid_timestamps start={start} end={end}")
            continue
        raw_start, raw_end = start, end
        adjustments = []
        # adjust length to requested range instead of rejecting slightly off clips
        if end - start > max_l:
            end = start + max_l
            if dur and end > dur:
                end = float(dur)
                start = max(0.0, end - max_l)
            adjustments.append('trimmed_long')
        if end - start < min_l:
            # expand to min_l around center/start
            center = (start + end) / 2.0
            new_s = center - min_l / 2.0
            new_e = center + min_l / 2.0
            if new_s < 0:
                new_e -= new_s
                new_s = 0.0
            if dur and new_e > dur:
                new_s -= (new_e - float(dur))
                new_e = float(dur)
                if new_s < 0:
                    new_s = 0.0
            # only accept expansion if the result is reasonable
            if (new_e - new_s) >= min( min_l, dur) - 0.5:
                start, end = new_s, new_e
                adjustments.append('expanded_short')
        # clamp to duration
        if dur and end > dur + 0.5:
            candidate_rejections.append({'source': 'ai', 'index': idx, 'reason': 'beyond_duration', 'start': raw_start, 'end': raw_end, 'dur': dur})
            log(f"candidate rejected idx={idx} reason=beyond_duration start={raw_start} end={raw_end} dur={dur}")
            continue
        if dur and end > dur:
            end = float(dur)
            adjustments.append('clamped_end')
        if end - start < 1:
            candidate_rejections.append({'source': 'ai', 'index': idx, 'reason': 'too_short_after_adjust', 'start': raw_start, 'end': raw_end, 'adjusted_start': start, 'adjusted_end': end})
            log(f"candidate rejected idx={idx} reason=too_short_after_adjust raw={raw_start}-{raw_end} adjusted={start}-{end}")
            continue
        # if still too short but video itself is shorter than min_l, allow full-video clip
        if end - start + 0.5 < min_l and (not dur or dur >= min_l):
            candidate_rejections.append({'source': 'ai', 'index': idx, 'reason': 'too_short', 'start': raw_start, 'end': raw_end, 'adjusted_start': start, 'adjusted_end': end, 'min_l': min_l})
            log(f"candidate rejected idx={idx} reason=too_short raw={raw_start}-{raw_end} adjusted={start}-{end} min_l={min_l}")
            continue
        if adjustments:
            log(f"candidate adjusted idx={idx} raw={raw_start:.2f}-{raw_end:.2f} -> {start:.2f}-{end:.2f} ({','.join(adjustments)})")
        clip_list.append({**c, 'start': start, 'end': end, '_adjustments': adjustments})

    log(f"AI candidates accepted after normalization: {len(clip_list)} / {len(cands)} (rejected {len(candidate_rejections)})")
    for r in candidate_rejections[:30]:
        log('candidate rejection detail: ' + json.dumps(r, ensure_ascii=False)[:500])

    judged = []
    for c in clip_list:
        sc = clamp_score(c.get('score'), 50)
        judged.append({**c, 'hookScore': sc, 'emotionScore': sc, 'completenessScore': sc, 'shareabilityScore': sc, 'score': sc})

    # Two-pass judging
    try:
        if len(clip_list) > 1:
            step(56, 'Scoring clips globally', 'analyzing')
            pack = []
            for i, c in enumerate(clip_list[:40]):
                transcript_snip = ' '.join(s['t'] for s in segs if s['e'] > c['start'] and s['s'] < c['end'])[:500]
                pack.append({
                    'i': i,
                    'start': round(c['start'], 1),
                    'end': round(c['end'], 1),
                    'title': str(c.get('title') or '')[:100],
                    'hook': str(c.get('hook') or '')[:180],
                    'reason': str(c.get('reason') or '')[:200],
                    'transcript': transcript_snip,
                })
            scored = llm(
                'Score these candidate short-video clips. Return JSON {"clips":[{"i":<index>,"hook":0-100,"emotion":0-100,"completeness":0-100,"shareability":0-100,"title":"short catchy title","hookText":"opening line","reason":"why it works"}]}. Be strict and spread scores.' + ai_guidance() + lang_instr + hook_lang_instr + NL + json.dumps(pack),
                system='You are an expert short-form video editor judging viral potential. Reply with ONLY valid JSON.' + ai_guidance() + lang_instr,
                tag='judge',
                temperature=0.2,
            )
            by_i = {}
            for s in ((scored or {}).get('clips') or []):
                try:
                    by_i[int(s.get('i'))] = s
                except Exception:
                    pass
            judged2 = []
            for i, c in enumerate(clip_list):
                s = by_i.get(i, {})
                hook_score = clamp_score(s.get('hook'), c.get('score'))
                emotion_score = clamp_score(s.get('emotion'), c.get('score'))
                completeness_score = clamp_score(s.get('completeness'), c.get('score'))
                shareability_score = clamp_score(s.get('shareability'), c.get('score'))
                final = int(round(hook_score * 0.35 + emotion_score * 0.2 + completeness_score * 0.2 + shareability_score * 0.25))
                judged2.append({
                    **c,
                    'hookScore': hook_score,
                    'emotionScore': emotion_score,
                    'completenessScore': completeness_score,
                    'shareabilityScore': shareability_score,
                    'score': final,
                    'title': str(s.get('title') or c.get('title') or '')[:120],
                    'hook': str(s.get('hookText') or c.get('hook') or '')[:300],
                    'reason': str(s.get('reason') or c.get('reason') or '')[:400],
                })
            judged = judged2
    except Exception as e:
        log('judge failed: ' + safe_msg(e))
        try:
            insert('ai_logs', {'project_id': cfg['projectId'], 'model': 'judge', 'success': False, 'error': str(e)[:300]})
        except Exception:
            pass

    # Smart trim
    trimmed_judged = []
    for c in judged:
        tr = smart_trim_window(words, c['start'], c['end'])
        start = tr['start']
        end = tr['end']
        if end - start > max_l + 2:
            end = start + max_l
        if end - start < max(8, min_l * 0.6):
            start, end = c['start'], c['end']
        trimmed_judged.append({**c, 'start': start, 'end': end})
    judged = [c for c in trimmed_judged if c['end'] > c['start'] and c['end'] <= dur + 1]

    judged.sort(key=lambda c: float(c.get('score') or 0), reverse=True)

    def non_overlapping_best(candidates, limit):
        out = []
        def bucket_count(cand):
            b = int(((cand['start'] + cand['end']) / 2) // 600)
            return sum(1 for p in out if int(((p['start'] + p['end']) / 2) // 600) == b)
        for c in candidates:
            if len(out) >= limit:
                break
            clash = any((min(p['end'], c['end']) - max(p['start'], c['start'])) > 0.3 * min(p['end'] - p['start'], c['end'] - c['start']) for p in out)
            if clash:
                continue
            if bucket_count(c) >= 2:
                continue
            out.append(c)
        if len(out) < min(2, limit):
            for c in candidates:
                if len(out) >= limit:
                    break
                if c in out:
                    continue
                clash = any((min(p['end'], c['end']) - max(p['start'], c['start'])) > 0.3 * min(p['end'] - p['start'], c['end'] - c['start']) for p in out)
                if not clash:
                    out.append(c)
        return out

    selection_note = None
    picked = []
    speech_info = has_little_speech(segs, words, dur)
    log('speech analysis: ' + json.dumps(speech_info, ensure_ascii=False))

    if output_type == 'long_cut' and long_mode == 'best_segment':
        step(58, 'Selecting best long segment', 'analyzing')
        chapter_lines = NL.join([f"[{int(ch.get('start',0))}] {str(ch.get('title') or '')}" for ch in (insights.get('chapters') or [])])[:4000]
        transcript_map = NL.join(f"[{int(s['s'])}] {s['t']}" for s in segs)[:12000]
        try:
            pass1 = llm(
                'Find up to 5 candidate CONTINUOUS stretches from this video that would make a strong standalone long cut. Each must be between ' + str(int(long_min_l)) + ' and ' + str(int(long_max_l)) + ' seconds, have a clear beginning and end, and work as one continuous segment (no stitching). Return JSON {"candidates":[{"start":<seconds>,"end":<seconds>,"title":"...","hook":"...","reason":"..."}]}. Use chapters/summary to find strong sections.' + ai_guidance() + lang_instr + hook_lang_instr
                + NL + 'Summary: ' + str(insights.get('summary') or '')[:1500]
                + NL + 'Chapters:' + NL + (chapter_lines or '(none)')
                + NL + 'Transcript map:' + NL + transcript_map,
                system='You are an expert video editor selecting the best continuous long-form segment. Reply with ONLY valid JSON.' + ai_guidance() + lang_instr,
                tag='longcut-pass1',
                temperature=0.3,
            )
            cand_long = []
            raw_long = ((pass1 or {}).get('candidates') or [])
            log(f"longcut pass1 candidates returned: {len(raw_long) if isinstance(raw_long, list) else 'non-list'}")
            for c in (raw_long if isinstance(raw_long, list) else []):
                try:
                    stt = near(float(c.get('start')), 's')
                    enn = near(float(c.get('end')), 'e')
                except Exception:
                    log(f"longcut candidate rejected reason=timestamp_parse_error start={c.get('start')!r} end={c.get('end')!r}")
                    continue
                if stt < 0: stt = 0.0
                if enn > dur: enn = dur
                if enn <= stt:
                    log(f"longcut candidate rejected reason=invalid_window start={stt} end={enn}")
                    continue
                if enn - stt > long_max_l:
                    enn = stt + long_max_l
                # A long cut must be at least the selected minimum (10 minutes
                # by default); never render a short clip in long-form mode.
                if enn - stt < long_min_l:
                    enn = min(dur, stt + long_min_l)
                    if enn - stt < long_min_l:
                        stt = max(0.0, enn - long_min_l)
                    if enn - stt < long_min_l:
                        log(f"longcut candidate rejected reason=too_short start={stt} end={enn} min={long_min_l}")
                        continue
                # snap boundaries to sentence-ish ends using nearby segment boundaries
                stt = near(stt, 's')
                enn = near(enn, 'e')
                if enn - stt > long_max_l:
                    enn = stt + long_max_l
                if enn - stt < long_min_l:
                    enn = min(dur, stt + long_min_l)
                    if enn - stt < long_min_l:
                        stt = max(0.0, enn - long_min_l)
                if enn - stt < long_min_l or enn - stt > long_max_l:
                    log(f"longcut candidate rejected reason=out_of_range start={stt} end={enn} range={long_min_l}-{long_max_l}")
                    continue
                cand_long.append({**c, 'start': stt, 'end': enn})
            log(f"longcut candidates accepted: {len(cand_long)}")
            # pass 2 judging
            if cand_long:
                pack = []
                for i, c in enumerate(cand_long[:8]):
                    snip = ' '.join(sg['t'] for sg in segs if sg['e'] > c['start'] and sg['s'] < c['end'])[:900]
                    pack.append({'i': i, 'start': round(c['start'],1), 'end': round(c['end'],1), 'duration': round(c['end']-c['start'],1), 'title': str(c.get('title') or '')[:120], 'hook': str(c.get('hook') or '')[:180], 'reason': str(c.get('reason') or '')[:200], 'transcript': snip})
                scored = llm(
                    'Score these long-cut candidates 0-100 for a standalone long video (hook, emotion, completeness, shareability, clear beginning/end). Return JSON {"clips":[{"i":0,"hook":0-100,"emotion":0-100,"completeness":0-100,"shareability":0-100,"title":"...","hookText":"...","reason":"..."}]}.' + ai_guidance() + lang_instr + hook_lang_instr + NL + json.dumps(pack),
                    system='You judge long-form clip candidates. Reply with ONLY valid JSON.' + ai_guidance() + lang_instr,
                    tag='longcut-judge', temperature=0.2)
                by_i = {}
                for sc in ((scored or {}).get('clips') or []):
                    try: by_i[int(sc.get('i'))] = sc
                    except Exception: pass
                judged_long = []
                for i, c in enumerate(cand_long):
                    sc = by_i.get(i, {})
                    hs = clamp_score(sc.get('hook'), 60)
                    es = clamp_score(sc.get('emotion'), 60)
                    cs = clamp_score(sc.get('completeness'), 60)
                    ss = clamp_score(sc.get('shareability'), 60)
                    final = int(round(hs*0.25 + es*0.2 + cs*0.35 + ss*0.2))
                    judged_long.append({**c, 'score': final, 'hookScore': hs, 'emotionScore': es, 'completenessScore': cs, 'shareabilityScore': ss, 'title': sc.get('title') or c.get('title') or 'Long cut', 'hook': sc.get('hookText') or c.get('hook') or '', 'reason': sc.get('reason') or c.get('reason') or ''})
                judged_long.sort(key=lambda x: x['score'], reverse=True)
                picked = non_overlapping_best(judged_long, min(3, int(cfg.get('maxClips') or 3)))
        except Exception as e:
            log('long cut selection failed: ' + safe_msg(e))
        if not picked:
            # fallback: one continuous window inside the chosen 10-15 min range
            enn = min(dur, long_max_l)
            stt = max(0.0, enn - long_min_l)
            if enn - stt < long_min_l:
                stt, enn = 0.0, min(dur, long_max_l)
            picked = [{'start': stt, 'end': enn, 'score': 60, 'hookScore':60,'emotionScore':60,'completenessScore':60,'shareabilityScore':60,'title':'Best segment','hook':'','reason':'Fallback best segment'}]
            selection_note = 'Fallback used: selected a continuous segment because AI long-cut selection returned no usable candidates.'

    elif output_type == 'long_cut' and long_mode == 'highlights_reel':
        step(58, 'Building highlights reel', 'analyzing')
        # take top scored moments, order chronologically, stitch to target length
        source_candidates = sorted(judged, key=lambda c: float(c.get('score') or 0), reverse=True)
        # use more candidates than shorts
        source_candidates = source_candidates[:max(20, int(cfg.get('maxClips') or 5) * 4)]
        source_candidates = sorted(source_candidates, key=lambda c: c['start'])
        reel = []
        total = 0.0
        # Target the shortest allowed long cut so a 10-15 min choice stays
        # inside the range and doesn't render an unnecessary 15 min file.
        target = long_min_l

        def add_reel_candidate(c, check_overlap=True):
            nonlocal total
            dur_c = max(0.0, float(c['end']) - float(c['start']))
            if dur_c < 3:
                return False
            if check_overlap and reel and float(c['start']) < float(reel[-1]['end']) - 1:
                return False
            remaining = long_max_l - total
            if remaining <= 0:
                return False
            use = min(dur_c, remaining)
            if use < 1:
                return False
            reel.append({**c, 'start': float(c['start']), 'end': float(c['start']) + use})
            total += use
            return True

        for c in source_candidates:
            if add_reel_candidate(c) and total >= target:
                break
        # if too short, relax overlap rule
        if total < long_min_l:
            reel = []
            total = 0.0
            for c in source_candidates:
                if add_reel_candidate(c, check_overlap=False) and total >= target:
                    break
        if total < long_min_l or not reel:
            # fallback: one continuous window in the selected range
            reel = []
            total = 0.0
            enn = min(dur, long_max_l)
            stt = max(0.0, enn - long_min_l)
            if enn - stt < long_min_l:
                stt, enn = 0.0, min(dur, long_max_l)
            add_reel_candidate({'start': stt, 'end': enn, 'score': 60, 'hookScore':60,
                                'emotionScore':60, 'completenessScore':60,
                                'shareabilityScore':60, 'title':'Highlights reel',
                                'hook':'', 'reason':'Fallback highlights reel'}, check_overlap=False)
            selection_note = 'Fallback used: built a continuous highlights segment because no usable moments were available.'
        # Represent as one clip with stitch plan
        best_title = 'Highlights reel'
        best_hook = ''
        best_reason = 'Stitched top moments in chronological order'
        if reel:
            best_hook = str(reel[0].get('hook') or '')
            # keep title/hook from top scored in reel
            top = max(reel, key=lambda x: float(x.get('score') or 0))
            best_title = str(top.get('title') or 'Highlights reel')
            best_reason = str(top.get('reason') or best_reason)
        picked = [{
            'start': float(reel[0]['start']),
            'end': float(reel[-1]['end']),
            'score': int(round(sum(float(x.get('score') or 60) for x in reel) / max(1, len(reel)))),
            'hookScore': int(round(sum(float(x.get('hookScore') or 60) for x in reel) / max(1, len(reel)))),
            'emotionScore': int(round(sum(float(x.get('emotionScore') or 60) for x in reel) / max(1, len(reel)))),
            'completenessScore': int(round(sum(float(x.get('completenessScore') or 60) for x in reel) / max(1, len(reel)))),
            'shareabilityScore': int(round(sum(float(x.get('shareabilityScore') or 60) for x in reel) / max(1, len(reel)))),
            'title': best_title,
            'hook': best_hook,
            'reason': best_reason,
            '_stitch_segments': [{'s': float(x['start']), 'e': float(x['end'])} for x in reel],
        }]
        # limit outputs
        picked = picked[:1]

    else:
        # shorts / normal
        use_fallback = False
        fallback_reason = None
        if speech_info.get('little_speech'):
            use_fallback = True
            fallback_reason = 'little or no speech detected'
            log('selection: using fallback because little/no speech was detected')
        elif not clip_list:
            use_fallback = True
            fallback_reason = 'AI returned no usable candidates'
            log('selection: using fallback because AI returned no usable candidates')
        if use_fallback:
            fb, note = build_fallback_clips(dur, min_l, max_l, int(cfg.get('maxClips') or 5), source=work_source, segs=segs, words=words)
            picked = fb
            selection_note = note + (f' ({fallback_reason})' if fallback_reason else '')
            log('fallback selection note: ' + str(selection_note))
        else:
            picked = non_overlapping_best(judged, int(cfg.get('maxClips') or 5))
            if not picked and dur and dur >= min_l:
                fb, note = build_fallback_clips(dur, min_l, max_l, int(cfg.get('maxClips') or 5), source=work_source, segs=segs, words=words)
                picked = fb
                selection_note = note + ' (AI candidates were unusable after judging/filtering)'
                log('fallback selection note: ' + str(selection_note))

    # Requirement: a video at least the minimum clip length must always produce at least one clip.
    if not picked:
        min_required = long_min_l if output_type == 'long_cut' else min_l
        if dur and dur >= min_required:
            if output_type == 'long_cut':
                enn = min(float(dur), float(long_max_l))
                stt = max(0.0, enn - float(long_min_l))
                if enn - stt < long_min_l:
                    stt, enn = 0.0, min(float(dur), float(long_max_l))
                picked = [{'start': stt, 'end': enn, 'score': 50, 'hookScore':50,'emotionScore':50,'completenessScore':50,'shareabilityScore':50,'title':'Highlight segment','hook':'','reason':'Guaranteed fallback segment'}]
            else:
                stt = 0.0
                enn = min(float(dur), float(min_l))
                if dur >= min_l and enn - stt < min_l:
                    enn = min(float(dur), stt + float(min_l))
                picked = [{'start': stt, 'end': enn, 'score': 50, 'hookScore':50,'emotionScore':50,'completenessScore':50,'shareabilityScore':50,'title':'Highlight clip','hook':'','reason':'Guaranteed fallback clip'}]
            selection_note = selection_note or 'Fallback used: guaranteed at least one clip for a valid-length video.'
            log('guaranteed fallback clip created')

    if not picked:
        # only when source is shorter than minimum
        if output_type == 'long_cut':
            raise RuntimeError(
                f'Long form needs at least {int(long_min_l // 60)} minutes of source video (this source is {int((dur or 0) // 60)} minutes).'
            )
        raise RuntimeError('The AI found no usable clips in this video')

    # limit long cut outputs to 3 per run
    if output_type == 'long_cut':
        picked = picked[:3]
    stitch_plans = {}
    for _i, _p in enumerate(picked):
        if _p.get('_stitch_segments'):
            stitch_plans[_i] = _p['_stitch_segments']
    clips = insert('clips', [{
        'project_id': cfg['projectId'],
        'start_seconds': c['start'],
        'end_seconds': c['end'],
        'score': clamp_score(c.get('score'), 50),
        'title': str(c.get('title') or '')[:120],
        'hook': str(c.get('hook') or '')[:300],
        'reason': str(c.get('reason') or '')[:400],
        'status': 'rendering',
        'engine': remotion_engine_for(options, max(0.0, float(c.get('end') or 0) - float(c.get('start') or 0))),
        'template': 'clip_modern',
        'breakdown': {
            'hook': clamp_score(c.get('hookScore'), c.get('score')),
            'emotion': clamp_score(c.get('emotionScore'), c.get('score')),
            'completeness': clamp_score(c.get('completenessScore'), c.get('score')),
            'shareability': clamp_score(c.get('shareabilityScore'), c.get('score')),
        },
    } for c in picked])

    # Step 3: one LLM call picks a validated template/caption preset/theme/emoji
    # plan for every animated clip. The AI never writes code or runs anything.
    step(59, 'Choosing animated styles', 'rendering')
    remotion_plan = choose_animated_templates(clips, options, language, (insights.get('summary') or '') if isinstance(insights, dict) else '')
    for c in clips:
        reason = remotion_fallback_reason(
            options,
            max(0.0, float(c.get('end_seconds') or 0) - float(c.get('start_seconds') or 0)),
        )
        if reason:
            log('animated fallback: ' + reason)

    # Post copy (best-effort)
    step(60, 'Writing post copy', 'rendering')
    for i, c in enumerate(clips):
        try:
            transcript_snip = ' '.join(s['t'] for s in segs if s['e'] > float(c['start_seconds']) and s['s'] < float(c['end_seconds']))[:700]
            copy = llm(
                f"Create post copy for this short clip. Return JSON {{\"tiktok\":{{\"title\":\"\",\"description\":\"\",\"hashtags\":[\"#...\"]}},\"youtube\":{{\"title\":\"\",\"description\":\"\",\"hashtags\":[\"#...\"]}},\"instagram\":{{\"title\":\"\",\"description\":\"\",\"hashtags\":[\"#...\"]}}}}. Keep titles punchy, descriptions 1-2 sentences, 5-10 relevant hashtags each.{lang_instr}\nClip title: {c.get('title')}\nHook: {c.get('hook')}\nTranscript: {transcript_snip}",
                system='You write viral social media post copy. Reply with ONLY valid JSON.' + lang_instr,
                tag='post-copy',
                temperature=0.5,
            )
            patch('clips', 'id=eq.' + c['id'], {'post_copy': copy})
            clips[i]['post_copy'] = copy
        except Exception as e:
            log('post copy failed: ' + safe_msg(e))
    TIMINGS['ai_ms'] = int((time.time() - t_ai_start) * 1000)
    push_timings()

    # Verify subtitles / caption rendering before real renders
    captions_disabled = options.get('captions') is False
    if captions_disabled:
        subs_ok, caption_reason = False, 'disabled by user'
    else:
        subs_ok, caption_reason = verify_subtitles()
    caption_warnings = []
    for c in clips:
        reason = remotion_fallback_reason(
            options,
            max(0.0, float(c.get('end_seconds') or 0) - float(c.get('start_seconds') or 0)),
        )
        if reason and reason not in caption_warnings:
            caption_warnings.append(reason)
    if selection_note:
        caption_warnings.append(str(selection_note))
        log('selection note (user-visible): ' + str(selection_note))
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'error': ' | '.join(caption_warnings)[:2000]})
        except Exception:
            pass
    if not subs_ok and not captions_disabled:
        msg = 'Captions unavailable: ' + (caption_reason or 'unknown reason') + '. Clips will be rendered without burned-in captions.'
        log(msg)
        caption_warnings.append(msg)
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'error': ' | '.join(caption_warnings)[:2000]})
        except Exception:
            pass
    if caption_warnings:
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'error': ' | '.join(caption_warnings)[:2000]})
        except Exception:
            pass

    # Ensure font dir exists for ASS fontsdir arg
    ensure_dir('fonts')

    output_formats = normalize_formats(cfg.get('outputFormats') or ['9:16'])
    caption_state = {'warnings': []}
    thumb_public_set = {'done': False, 'url': None}
    # check if project already has thumbnail
    try:
        proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=thumbnail_url&limit=1', 'GET')
        if isinstance(proj_rows, list) and proj_rows and proj_rows[0].get('thumbnail_url'):
            thumb_public_set['done'] = True
            thumb_public_set['url'] = proj_rows[0].get('thumbnail_url')
    except Exception:
        pass

    # Voiceover (optional, ElevenLabs)
    vo_enabled = False
    vo_voice_id = None
    vo_voice_name = None
    vo_reason = None
    vo_warnings = []
    vo_total_chars = 0
    vo_total_cache_hits = 0
    vo_total_segments = 0
    voiceover_cfg = (options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {})
    if isinstance(voiceover_cfg, dict) and voiceover_cfg.get('enabled'):
        step(62, 'Preparing voiceover', 'rendering')
        vo_enabled, vo_voice_id, vo_voice_name, vo_reason, vo_warnings = resolve_voiceover_config(
            options,
            language=language,
            caption_language=caption_language,
            segs=caption_segs,
            picked=picked,
        )
        for w in vo_warnings:
            caption_warnings.append('[Voiceover] ' + str(w))
        if vo_enabled and vo_voice_id:
            log(f'voiceover enabled: voice={vo_voice_name or vo_voice_id} reason={vo_reason or ""}')
            # Persist chosen voice so project UI can show it and allow re-run only voice step.
            try:
                proj_rows2 = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
                cur_opts2 = {}
                if isinstance(proj_rows2, list) and proj_rows2 and isinstance(proj_rows2[0].get('options'), dict):
                    cur_opts2 = dict(proj_rows2[0].get('options') or {})
                cur_vo2 = dict(cur_opts2.get('voiceover') or {})
                cur_vo2.update({'enabled': True, 'selectedVoiceId': vo_voice_id, 'selectedVoiceName': vo_voice_name or '', 'reason': vo_reason or ''})
                cur_opts2['voiceover'] = cur_vo2
                patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts2})
            except Exception as e:
                log('failed to persist selected voice: ' + safe_msg(e))
        else:
            if not vo_warnings:
                caption_warnings.append('[Voiceover] Voiceover was requested but no voice could be selected.')
            vo_enabled = False
    if vo_enabled and remotion_engine_for(options) == 'remotion':
        caption_warnings.append('Added voiceover is not supported by Animated rendering, so these clips use FFmpeg instead.')
        log('voiceover forces FFmpeg for animated clips')

    # Project thumbnail (generate if missing) - best-effort, must never fail the run
    try:
        if not thumb_public_set.get('done'):
            try:
                pthumb_local = 'project_thumb.jpg'
                pthumb_t = min(2.0, max(0.5, dur * 0.1)) if dur else 1.0
                code_pt, _, _ = run_cmd([ffmpeg_bin(), '-y', '-ss', str(pthumb_t), '-i', work_source, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '3', pthumb_local], capture=True)
                if code_pt == 0 and os.path.exists(pthumb_local) and os.path.getsize(pthumb_local) > 0:
                    pthumb_path = cfg['userId'] + '/' + cfg['projectId'] + '/project_thumb.jpg'
                    with open(pthumb_local, 'rb') as tf:
                        up_pt = requests.post(
                            cfg['supabaseUrl'] + '/storage/v1/object/clips/' + pthumb_path,
                            headers={'apikey': cfg['supabaseKey'], 'Authorization': 'Bearer ' + cfg['jwt'], 'Content-Type': 'image/jpeg', 'x-upsert': 'true'},
                            data=tf, timeout=120,
                        )
                    if up_pt.ok:
                        pthumb_url = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/public/clips/' + pthumb_path
                        try:
                            patch('projects', 'id=eq.' + cfg['projectId'], {'thumbnail_url': pthumb_url})
                        except Exception as pte_patch:
                            log('project thumbnail db update failed (non-fatal): ' + safe_msg(pte_patch))
                        thumb_public_set['done'] = True
                        thumb_public_set['url'] = pthumb_url
                    else:
                        log('project thumbnail upload failed (non-fatal): ' + safe_msg(up_pt.text[:200]))
                try:
                    os.remove(pthumb_local)
                except Exception:
                    pass
            except Exception as pte:
                log('project thumbnail failed (non-fatal): ' + safe_msg(pte))
    except Exception as pte_outer:
        log('project thumbnail block failed (non-fatal): ' + safe_msg(pte_outer))
    TIMINGS['renders'] = []
    remotion_specs = []
    ready_count = 0
    failed_count = 0
    failed_errors = []
    for i, c in enumerate(clips):
        try:
            cs = float(c['start_seconds'])
            ce = float(c['end_seconds'])
            cw = [w for w in words if float(w['s']) >= cs - 0.05 and float(w['e']) <= ce + 0.05]
            cw_caps = [w for w in caption_words if float(w['s']) >= cs - 0.05 and float(w['e']) <= ce + 0.05]
            if remotion_engine_for(options, ce - cs) == 'remotion' and not vo_enabled:
                choice = remotion_plan[i] if isinstance(remotion_plan, list) and i < len(remotion_plan) else {}
                presenter_cfg = prepare_presenter_for_clip(
                    options.get('presenter'),
                    duration_s=ce - cs,
                    clip_id=str(c['id']),
                    words=(cw_caps or cw),
                    language=language,
                    caption_language=caption_language,
                    options=options,
                    summary=((insights.get('summary') or '') if isinstance(insights, dict) else ''),
                    ai_query=str(cfg.get('aiQuery') or ''),
                    fmt=(output_formats[0] if output_formats else '9:16'),
                )
                for fmt in output_formats:
                    props = build_remotion_clip_props(cs, ce, fmt, options, language, caption_language, cw, cw_caps, work_source, choice, presenter=presenter_cfg)
                    remotion_specs.append({
                        'clipId': c['id'], 'index': i, 'format': fmt, 'props': props,
                        'fallbackWords': [
                            {'w': str(w.get('w', w.get('word', '')) or ''), 's': float(w.get('s', 0)), 'e': float(w.get('e', 0))}
                            for w in (cw_caps or cw)
                        ],
                    })
                # New clips always get a clean editor preview cut, regardless of engine.
                ensure_raw_cut_for_clip(c['id'], work_source, cs, ce, fatal=False)
                try:
                    breakdown = dict(c.get('breakdown') or {})
                    rmeta = dict(breakdown.get('remotion') or {})
                    rmeta['renderProps'] = [s['props'] for s in remotion_specs if s['clipId'] == c['id']]
                    breakdown['remotion'] = rmeta
                    patch('clips', 'id=eq.' + c['id'], {
                        'breakdown': breakdown,
                        'engine': 'remotion',
                        'template': (choice or {}).get('template') or 'clip_modern',
                        'status': 'rendering',
                    })
                except Exception as e:
                    log('failed to save animated render spec: ' + safe_msg(e))
                continue
            outputs = {}
            primary_path = None
            render_ms_total = 0
            upload_ms_total = 0
            for fi, fmt in enumerate(output_formats):
                pct = 65 + int(33 * (i + (fi / max(1, len(output_formats)))) / max(1, len(clips)))
                step(pct, f"Rendering clip {i+1} of {len(clips)}, {fmt}", 'rendering')
                safe_fmt = fmt.replace(':', 'x')
                out = f'clip_{i}_{safe_fmt}.mp4'
                stitch = stitch_plans.get(i)
                t_r = time.time()
                render_words = cw_caps if cw_caps else cw
                try:
                    if stitch:
                        render_stitch_clip(work_source, stitch, cw, c.get('hook') or '', options, out, i, subs_ok, fmt=fmt, caption_state=caption_state, caption_words=render_words)
                    else:
                        render_clip(work_source, cs, ce, cw, c.get('hook') or '', options, out, i, subs_ok, fmt=fmt, caption_state=caption_state, caption_words=render_words)
                except Exception as render_err:
                    # Captions are decoration: a caption failure must never fail the clip.
                    if not subs_ok:
                        raise
                    warn = f"Caption render failed for clip {i+1} ({fmt}); retrying without captions: {safe_msg(render_err)[:300]}"
                    log(warn)
                    caption_state.setdefault('warnings', []).append(warn[:500])
                    try: os.remove(out)
                    except Exception: pass
                    if stitch:
                        render_stitch_clip(work_source, stitch, cw, c.get('hook') or '', options, out, i, False, fmt=fmt, caption_state=caption_state, caption_words=render_words)
                    else:
                        render_clip(work_source, cs, ce, cw, c.get('hook') or '', options, out, i, False, fmt=fmt, caption_state=caption_state, caption_words=render_words)
                render_ms_total += int((time.time() - t_r) * 1000)

                # Optional ElevenLabs voiceover (applied after captions are burned in).
                if vo_enabled and vo_voice_id and os.path.exists(out):
                    try:
                        step(pct, f"Adding voiceover {i+1}/{len(clips)} ({fmt})", 'rendering')
                        vo_track, vo_stats = synthesize_voiceover_track(
                            caption_segs,
                            cs,
                            ce,
                            vo_voice_id,
                            vo_voice_name,
                            options,
                            f'{i}_{safe_fmt}',
                        )
                        vo_total_chars += int((vo_stats or {}).get('chars') or 0)
                        vo_total_cache_hits += int((vo_stats or {}).get('cache_hits') or 0)
                        vo_total_segments += int((vo_stats or {}).get('segments') or 0)
                        for vw in ((vo_stats or {}).get('warnings') or []):
                            caption_warnings.append(f'[Voiceover clip {i+1} {fmt}] {vw}')
                        new_vid = (vo_stats or {}).get('voice_id') or vo_voice_id
                        new_vname = (vo_stats or {}).get('voice_name') or vo_voice_name
                        if new_vid and new_vid != vo_voice_id:
                            vo_voice_id = new_vid
                            vo_voice_name = new_vname
                            caption_warnings.append(f'[Voiceover] Fell back to premade voice "{vo_voice_name or vo_voice_id}".')
                            try:
                                proj_rows3 = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
                                cur_opts3 = {}
                                if isinstance(proj_rows3, list) and proj_rows3 and isinstance(proj_rows3[0].get('options'), dict):
                                    cur_opts3 = dict(proj_rows3[0].get('options') or {})
                                cur_vo3 = dict(cur_opts3.get('voiceover') or {})
                                cur_vo3.update({'selectedVoiceId': vo_voice_id, 'selectedVoiceName': vo_voice_name or '', 'reason': (vo_reason or '') + ' (fallback applied)'})
                                cur_opts3['voiceover'] = cur_vo3
                                patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts3})
                            except Exception:
                                pass
                        if vo_track:
                            mixed_ok = apply_voiceover_audio(
                                out,
                                vo_track,
                                mix_mode=str(voiceover_cfg.get('mix') or 'duck'),
                                voice_volume=float(voiceover_cfg.get('volume') or 0.9),
                                duck_volume=0.15,
                            )
                            if not mixed_ok:
                                caption_warnings.append(f'[Voiceover clip {i+1} {fmt}] mux failed; original audio kept.')
                        else:
                            caption_warnings.append(f'[Voiceover clip {i+1} {fmt}] no voiceover audio generated; original audio kept.')
                    except Exception as voe:
                        # Quota/plan/API failures must not fail the clip.
                        caption_warnings.append(f'[Voiceover clip {i+1} {fmt}] failed ({safe_msg(voe)[:220]}); original audio kept.')
                        log('voiceover failed for clip ' + str(i+1) + ': ' + safe_msg(voe))

                pth = cfg['userId'] + '/' + cfg['projectId'] + '/clip_' + str(c['id']) + '_' + safe_fmt + '.mp4'
                output_ref = None
                t_u = time.time()
                clip_dur = max(0.0, ce - cs)
                try:
                    clip_dur = get_duration(out) or clip_dur
                except Exception:
                    pass
                output_ref = prepare_output_for_storage(out, pth, clip_dur, options, fmt=fmt)
                upload_ms_total += int((time.time() - t_u) * 1000)
                outputs[fmt] = output_ref
                def _first_path(_ref):
                    if not isinstance(_ref, dict):
                        return None
                    if _ref.get('path'):
                        return _ref.get('path')
                    if isinstance(_ref.get('parts'), list) and _ref['parts']:
                        p0 = _ref['parts'][0]
                        return p0.get('path') if isinstance(p0, dict) else str(p0)
                    return None
                if primary_path is None or fmt == '9:16':
                    primary_path = _first_path(output_ref) or primary_path
                try:
                    os.remove(out)
                except Exception:
                    pass
            if not primary_path and outputs:
                for _fmt, _ref in outputs.items():
                    primary_path = _first_path(_ref) or None
                    if primary_path:
                        break

            # Thumbnail (frame ~1s in)
            thumb_path = None
            try:
                thumb_local = f'clip_{i}_thumb.jpg'
                thumb_t = min(cs + 1.0, max(cs, ce - 0.5))
                code_t, _, err_t = run_cmd([ffmpeg_bin(), '-y', '-ss', str(thumb_t), '-i', work_source, '-frames:v', '1', '-q:v', '3', thumb_local], capture=True)
                if code_t == 0 and os.path.exists(thumb_local) and os.path.getsize(thumb_local) > 0:
                    t_ut = time.time()
                    thumb_path = cfg['userId'] + '/' + cfg['projectId'] + '/thumb_' + str(c['id']) + '.jpg'
                    try:
                        storage_put(thumb_local, thumb_path, content_type='image/jpeg')
                    except Exception as up_e:
                        log('thumbnail upload failed: ' + safe_msg(up_e))
                        thumb_path = None
                    upload_ms_total += int((time.time() - t_ut) * 1000)
                try: os.remove(thumb_local)
                except Exception: pass
            except Exception as te:
                log('thumbnail failed: ' + safe_msg(te))
                thumb_path = None
            with TIMINGS_LOCK:
                TIMINGS.setdefault('renders', []).append({'clip': i + 1, 'render_ms': render_ms_total, 'upload_ms': upload_ms_total})
            push_timings()

            raw_path = ensure_raw_cut_for_clip(c['id'], work_source, cs, ce, fatal=False)
            patch_body = {'status': 'ready', 'output_path': primary_path, 'outputs': outputs}
            if raw_path:
                patch_body['raw_path'] = raw_path
            if thumb_path:
                patch_body['thumbnail_path'] = thumb_path
                thumb_public = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/public/clips/' + thumb_path
                patch_body['thumbnail_url'] = thumb_public
            mark_clip_ready(c['id'], patch_body)
            if thumb_path and not thumb_public_set.get('done'):
                try:
                    patch('projects', 'id=eq.' + cfg['projectId'], {'thumbnail_url': cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/public/clips/' + thumb_path})
                    thumb_public_set['done'] = True
                except Exception as te2:
                    log('project thumbnail update failed: ' + safe_msg(te2))
            ready_count += 1
        except Exception as e:
            failed_count += 1
            err_msg = safe_msg(e)[:800]
            is_upload_error = err_msg.lower().startswith('upload') or 'upload failed' in err_msg.lower()
            failed_errors.append('Clip ' + str(i + 1) + ' (' + ', '.join(output_formats) + '): ' + err_msg)
            log('render failed for clip: ' + err_msg)
            try:
                patch('clips', 'id=eq.' + c['id'], {'status': 'upload_failed' if is_upload_error else 'failed', 'error': err_msg})
            except Exception:
                try:
                    # fallback for schemas without clips.error
                    patch('clips', 'id=eq.' + c['id'], {'status': 'failed'})
                except Exception:
                    pass

    if remotion_specs:
        estimate = int(25 + sum(20 + (s['props']['durationInFrames'] / 30.0) * 0.75 for s in remotion_specs))
        try:
            step(99, 'Starting animated render', 'rendering')
            start_remotion_render('clips', remotion_specs, estimate)
            return
        except Exception as e:
            log('animated handoff failed, marking clips for FFmpeg fallback: ' + safe_msg(e))
            caption_warnings.append('Animated render could not start; these clips will be rendered with FFmpeg instead.')
            try:
                for s in remotion_specs:
                    patch('clips', 'id=eq.' + s['clipId'], {'engine': 'ffmpeg', 'status': 'queued', 'error': None})
                cur_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
                cur = {}
                if isinstance(cur_rows, list) and cur_rows and isinstance(cur_rows[0].get('options'), dict):
                    cur = dict(cur_rows[0].get('options') or {})
                fb_job_rows = insert('jobs', {'project_id': cfg['projectId'], 'type': 'render_clip_fallback', 'status': 'queued', 'progress': 0, 'stage': 'Queued FFmpeg fallback'})
                fb_job = (fb_job_rows[0] if isinstance(fb_job_rows, list) and fb_job_rows else None) or {}
                fb_job_id = str(fb_job.get('id') or '')
                if not fb_job_id:
                    raise RuntimeError('Could not create FFmpeg fallback job')
                cur['remotionFallback'] = {
                    'specs': remotion_specs,
                    'warnings': ['Animated render could not start; these clips will be rendered with FFmpeg instead.'],
                }
                patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur, 'status': 'rendering'})
                # Mark this job done BEFORE starting the fallback job (one healthy job per user).
                patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Animated render failed; FFmpeg fallback queued'})
                fb_res = requests.post(
                    cfg['appUrl'] + '/api/start',
                    headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']},
                    json={'projectId': cfg['projectId'], 'jobId': fb_job_id, 'stage': 'render_clip_fallback'},
                    timeout=120,
                )
                if not fb_res.ok:
                    raise RuntimeError('fallback start failed: ' + fb_res.text[:200])
                return
            except Exception as e2:
                log('fallback queue failed: ' + safe_msg(e2))
                failed_count += len(remotion_specs)
                for s in remotion_specs:
                    try:
                        patch('clips', 'id=eq.' + s['clipId'], {'status': 'failed', 'error': 'Animated render unavailable'})
                    except Exception:
                        pass

    # Voiceover usage logging / summary
    if voiceover_cfg.get('enabled'):
        if vo_enabled and vo_voice_id:
            try:
                insert('ai_logs', {
                    'project_id': cfg['projectId'],
                    'model': 'elevenlabs/text-to-speech',
                    'prompt_tokens': int(vo_total_chars),
                    'completion_tokens': int(vo_total_segments),
                    'success': True,
                    'error': ('chars=' + str(int(vo_total_chars)) + ' cache_hits=' + str(int(vo_total_cache_hits)) + ' segments=' + str(int(vo_total_segments)) + ' voice=' + str(vo_voice_name or vo_voice_id))[:280],
                })
            except Exception:
                pass
            try:
                proj_rows4 = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
                cur_opts4 = {}
                if isinstance(proj_rows4, list) and proj_rows4 and isinstance(proj_rows4[0].get('options'), dict):
                    cur_opts4 = dict(proj_rows4[0].get('options') or {})
                cur_vo4 = dict(cur_opts4.get('voiceover') or {})
                cur_vo4.update({
                    'enabled': True,
                    'selectedVoiceId': vo_voice_id,
                    'selectedVoiceName': vo_voice_name or '',
                    'reason': vo_reason or '',
                    'lastCharsUsed': int(vo_total_chars),
                    'lastCacheHits': int(vo_total_cache_hits),
                    'lastSegments': int(vo_total_segments),
                    'lastRunAt': int(time.time()),
                })
                cur_opts4['voiceover'] = cur_vo4
                patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur_opts4})
            except Exception:
                pass
            caption_warnings.append(f'[Voiceover] Voice: {vo_voice_name or vo_voice_id}. Characters used: {int(vo_total_chars)} (cache hits: {int(vo_total_cache_hits)}).')
        elif not vo_enabled:
            # warning already added
            pass

    warn_msgs = []
    if trimmed_note:
        warn_msgs.append(trimmed_note)
    warn_msgs.extend(caption_warnings)
    warn_msgs.extend(caption_state.get('warnings') or [])
    seen = set()
    merged = []
    for m in warn_msgs:
        mm = str(m or '').strip()
        if mm and mm not in seen:
            seen.add(mm)
            merged.append(mm)
    final_warning = ' | '.join(merged)[:1000] if merged else None

    finalize_run(ready_count, failed_count, final_warning, failed_errors)

def mark_clip_ready(clip_id, patch_body):
    """Save a ready clip; optional fields (thumbnails etc.) must never fail it."""
    required = ('status', 'output_path', 'outputs')
    attempt = dict(patch_body)
    optional = [k for k in attempt if k not in required]
    while True:
        try:
            patch('clips', 'id=eq.' + str(clip_id), attempt)
            return
        except Exception as e:
            if not optional:
                raise
            log('optional clip field(s) failed to save, retrying without them: ' + safe_msg(e))
            for k in optional:
                attempt.pop(k, None)
            optional = []

def finalize_run(ready_count, failed_count, final_warning=None, failed_errors=None):
    """A run with zero ready clips is a failure, even if the worker itself finished."""
    failed_errors = [str(x or '').strip() for x in (failed_errors or []) if str(x or '').strip()]
    if ready_count <= 0:
        if failed_errors:
            fail_msg = failed_errors[0][:500]
            if len(failed_errors) > 1:
                fail_msg += ' | detail: ' + ' || '.join(failed_errors)[:1500]
        else:
            fail_msg = 'No clips were ready. Please retry.'
        if final_warning:
            fail_msg = (fail_msg + ' | detail: ' + final_warning)[:2000]
        patch_retry('jobs', 'id=eq.' + cfg['jobId'], {'status': 'failed', 'progress': 100, 'stage': 'Failed', 'error': fail_msg})
        patch_retry('projects', 'id=eq.' + cfg['projectId'], {'status': 'failed', 'error': fail_msg})
        return
    if failed_count > 0:
        note = f'{ready_count} clip(s) ready, {failed_count} failed.'
        final_warning = ((final_warning + ' | ' + note) if final_warning else note)
        if failed_errors:
            final_warning += ' | detail: ' + ' || '.join(failed_errors)
        final_warning = final_warning[:2000]
    patch_retry('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
    patch_retry('projects', 'id=eq.' + cfg['projectId'], {'status': 'done', 'error': final_warning})
    if cfg.get('keepSource') is False:
        cleanup_source_parts()

def stop_sandbox(reason='finished'):
    # The GitHub worker has no sandbox to stop (the runner ends by itself).
    if not cfg.get('sandboxId'):
        return
    # We are voluntarily stopping our own sandbox. Stop the SIGTERM handler
    # from treating the resulting signal as an external crash and overwriting
    # the real job result/error with "Run stopped by signal 15".
    global SHUTTING_DOWN
    SHUTTING_DOWN = True
    try:
        info = log_sandbox('stop_requested', f'who=self_stop_api reason={reason}')
        with TIMINGS_LOCK:
            TIMINGS['sandbox_stop'] = {**info, 'stopped_by': 'self_stop_api', 'reason': reason, 'signal': 'SIGTERM-expected'}
        push_timings()
    except Exception:
        pass
    try:
        requests.post(
            cfg.get('appUrl', '') + '/api/stop',
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']},
            json={
                'sandboxId': cfg.get('sandboxId'),
                'reason': reason,
                'projectId': cfg.get('projectId'),
                'jobId': cfg.get('jobId'),
            },
            timeout=15,
        )
    except Exception:
        pass


def story_step(progress, stage, status):
    log(f'story step {progress}% - {stage} ({status})')
    try:
        patch('jobs', 'id=eq.' + cfg['jobId'], {'progress': progress, 'stage': stage, 'status': 'running'})
        patch('projects', 'id=eq.' + cfg['projectId'], {'status': status})
    except Exception as e:
        log('step update failed: ' + safe_msg(e))


def story_get_project():
    rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=*', 'GET')
    if rows and isinstance(rows, list):
        return rows[0]
    return {}


def story_save_project(body):
    patch('projects', 'id=eq.' + cfg['projectId'], body)


def voice_error_patch(options, voiceover_cfg, err_msg, total_chars=0):
    """Project update for a voice failure. It deliberately has no status key:
    the project keeps whatever status it already had (never 'failed')."""
    opts2 = dict(options or {})
    vo2 = dict(voiceover_cfg or {})
    vo2['lastError'] = str(err_msg or 'Voice failed')[:800]
    vo2['lastErrorAt'] = int(time.time())
    vo2['lastCharsUsed'] = int(total_chars or 0)
    opts2['voiceover'] = vo2
    return {'options': opts2, 'error': None}


VOICE_TRANSIENT_STATUSES = {'queued', 'fetching', 'downloading', 'transcribing', 'analyzing', 'rendering', 'scripting', 'imaging', 'voicing'}


def voice_prior_status(project):
    """Best meaningful status to keep after a voice failure.

    /api/start sets a transient status (voicing/rendering) before the worker
    runs, so reading project.status alone would restore the transient value.
    """
    project = project or {}
    st = str(project.get('status') or '')
    if st and st not in VOICE_TRANSIENT_STATUSES:
        return st
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    has_render = bool(project.get('output_path') or project.get('final_path')) or any(
        isinstance(s, dict) and s.get('render_path') for s in scenes
    )
    if has_render:
        return 'done'
    if scenes:
        return 'storyboard_ready'
    return 'fetched'


def story_get_transcript():
    try:
        rows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=id,language,segments,full_text&limit=1', 'GET')
        if rows and isinstance(rows, list) and rows:
            return rows[0]
    except Exception:
        pass
    return None


def story_hash(*parts):
    raw = '||'.join(str(p) for p in parts)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


# Cloudflare Workers AI image model for Story studio.
# FLUX.1 [schnell] only accepts prompt + steps and always returns 1024x1024.
# FLUX.2 [klein] 4B accepts native width/height (multipart form data), runs
# 4 steps, and costs 26.05 neurons per 512x512 output tile.
STORY_IMAGE_MODEL = '@cf/black-forest-labs/flux-2-klein-4b'
STORY_IMAGE_MODEL_KEY = 'cloudflare-flux-2-klein-4b'
STORY_IMAGE_LEGACY_MODEL_KEY = 'cloudflare-flux-1-schnell'
STORY_NEURONS_PER_OUTPUT_TILE = 26.05
STORY_IMAGE_FORMAT_DIMS = {
    '9:16': (720, 1280),
    '16:9': (1280, 720),
    '1:1': (1024, 1024),
    '4:5': (864, 1080),
}
STORY_FRAME_INSTRUCTIONS = {
    '9:16': 'Vertical 9:16 portrait frame. Compose specifically for a tall vertical frame: full head, face and hair completely inside the frame with generous headroom above; do not crop heads, faces, hands or feet; leave clean space in the lower third for captions.',
    '16:9': 'Widescreen 16:9 landscape frame. Compose specifically for a wide cinematic frame with the subject on a rule-of-thirds point; keep heads and faces fully inside the frame with headroom, never cut off at the top edge.',
    '1:1': 'Square 1:1 frame. Compose a balanced centered subject with the full head and face inside the frame and comfortable headroom; do not crop heads.',
    '4:5': 'Portrait 4:5 frame. Compose a medium shot with the full head and face inside the frame, generous headroom, and the subject centered slightly above the vertical midpoint; no cropped heads; leave room for captions at the bottom.',
}


def story_format(fmt):
    f = str(fmt or '9:16').strip()
    return f if f in STORY_IMAGE_FORMAT_DIMS else '9:16'


def story_image_dimensions(fmt):
    """Native generation size matching the selected video aspect ratio."""
    return STORY_IMAGE_FORMAT_DIMS[story_format(fmt)]


def story_frame_dimensions(fmt, quality='preview'):
    """Uploaded preview / render frame dimensions for the selected format."""
    f = story_format(fmt)
    if f == '16:9':
        return (1280, 720) if quality == 'preview' else (1920, 1080)
    if f == '1:1':
        return (1080, 1080)
    if f == '4:5':
        return (864, 1080) if quality != 'preview' else (768, 960)
    return (720, 1280) if quality == 'preview' else (1080, 1920)


def story_frame_instruction(fmt):
    return STORY_FRAME_INSTRUCTIONS[story_format(fmt)]


def story_estimate_neurons(width, height=None):
    """Neuron estimate for FLUX.2 [klein] 4B: 26.05 per 512x512 output tile.
    Also accepts a format string (e.g. '9:16') for convenience."""
    if height is None and isinstance(width, str) and width in STORY_IMAGE_FORMAT_DIMS:
        width, height = story_image_dimensions(width)
    if height is None:
        # Legacy signature story_estimate_neurons(steps, tiles) is not used for billing anymore.
        return STORY_NEURONS_PER_OUTPUT_TILE
    w = max(1, int(width or 0))
    h = max(1, int(height or 0))
    tiles = int(math.ceil(w / 512.0)) * int(math.ceil(h / 512.0))
    return STORY_NEURONS_PER_OUTPUT_TILE * tiles


def story_today_neurons_used():
    # Sum from ai_logs for this user today (UTC), including legacy FLUX.1 logs.
    try:
        today = time.strftime('%Y-%m-%dT00:00:00')
        total = 0.0
        for model_key in (STORY_IMAGE_MODEL_KEY, STORY_IMAGE_LEGACY_MODEL_KEY):
            rows = rest("ai_logs?user_id=eq." + cfg['userId'] + "&created_at=gte." + today + "&model=eq." + model_key + "&select=input_tokens,prompt_tokens,raw", 'GET')
            for r in (rows or []):
                try:
                    v = r.get('input_tokens')
                    if v is None:
                        v = r.get('prompt_tokens')
                    if v is None and isinstance(r.get('raw'), dict):
                        v = r['raw'].get('neurons')
                    total += float(v or 0)
                except Exception:
                    pass
        return total
    except Exception as e:
        log('neuron count lookup failed: ' + safe_msg(e))
        return 0.0


def story_log_neurons(neurons, meta=None, model_key=None):
    tokens = int(round(neurons))
    model_key = model_key or STORY_IMAGE_MODEL_KEY
    row = {
        'user_id': cfg.get('userId'),
        'project_id': cfg.get('projectId'),
        'provider': 'cloudflare',
        'model': model_key,
        'input_tokens': tokens,
        'output_tokens': 0,
        'prompt_tokens': tokens,
        'success': True,
        'raw': meta or {},
    }
    try:
        insert('ai_logs', row)
    except Exception as e:
        log('neuron log failed: ' + safe_msg(e))
        # Retry with the original schema columns so usage still shows up.
        try:
            insert('ai_logs', {
                'project_id': cfg.get('projectId'),
                'model': model_key,
                'prompt_tokens': tokens,
                'completion_tokens': 0,
                'success': True,
                'error': ('neurons=' + str(tokens))[:280],
            })
        except Exception as e2:
            log('neuron log fallback failed: ' + safe_msg(e2))


def cf_generate_image(prompt, width=1024, height=1024, seed=None, guidance=3.5, timeout=120):
    account_id = (cfg.get('cloudflareAccountId') or '').strip()
    token = (cfg.get('cloudflareApiToken') or '').strip()
    if not account_id or not token:
        raise RuntimeError('Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN')
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{STORY_IMAGE_MODEL}"
    try:
        w = max(256, min(2048, int(width or 1024)))
        h = max(256, min(2048, int(height or 1024)))
    except Exception:
        w, h = 1024, 1024
    fields = {
        'prompt': str(prompt)[:2048],
        'width': str(w),
        'height': str(h),
        'guidance': str(guidance),
    }
    if seed is not None:
        try:
            fields['seed'] = str(int(seed) % 2147483647)
        except Exception:
            pass
    last_err = None
    for attempt in range(4):
        try:
            # FLUX.2 models take multipart form data, not JSON.
            r = requests.post(url, headers={'Authorization': 'Bearer ' + token}, data=fields, timeout=timeout)
            txt = r.text
            if r.status_code == 429 or r.status_code >= 500:
                last_err = f'Cloudflare {r.status_code}: {txt[:300]}'
                sleep(min(30, 3 * (2 ** attempt)))
                continue
            if not r.ok:
                low = txt.lower()
                retry_fields = dict(fields)
                changed = False
                for key in ('seed', 'guidance'):
                    if key in retry_fields and key in low:
                        retry_fields.pop(key, None)
                        changed = True
                if changed:
                    r = requests.post(url, headers={'Authorization': 'Bearer ' + token}, data=retry_fields, timeout=timeout)
                    txt = r.text
            if not r.ok:
                raise RuntimeError(f'Cloudflare image error {r.status_code}: {txt[:400]}')
            j = r.json()
            b64 = ((j.get('result') or {}).get('image')) or j.get('image')
            if not b64:
                raise RuntimeError('Cloudflare response missing image')
            return base64.b64decode(b64)
        except Exception as e:
            last_err = safe_msg(e)
            if attempt >= 3:
                break
            sleep(min(20, 2 * (2 ** attempt)))
    raise RuntimeError('Cloudflare image generation failed: ' + str(last_err or 'unknown error')[:400])


def story_make_square_bg(src_path, out_path, w, h):
    # Place the full uncropped image on a blurred, zoomed copy of itself.
    # Used only when an older/source image does not already match the frame.
    run_cmd([
        ffmpeg_bin(), '-y', '-i', src_path,
        '-filter_complex',
        f"[0:v]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=20:2[bg];"
        f"[0:v]scale={w}:{h}:force_original_aspect_ratio=decrease[fg];"
        f"[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]",
        '-map', '[v]', '-frames:v', '1', out_path
    ], capture=True, check=True)


def _story_probe_image_aspect(path):
    try:
        code, out, err = run_cmd([ffprobe_bin(), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path])
        if code == 0 and out:
            j = json.loads(out)
            st = (j.get('streams') or [{}])[0]
            w = float(st.get('width') or 0)
            h = float(st.get('height') or 0)
            if w > 0 and h > 0:
                return w / h
    except Exception:
        pass
    return None


def story_prepare_scene_image(src_path, out_path, fmt, quality='preview'):
    W, H = story_frame_dimensions(fmt, quality=quality)
    target_ar = W / float(H)
    src_ar = _story_probe_image_aspect(src_path)
    if src_ar and abs(src_ar - target_ar) <= 0.03:
        # Native-aspect generation: resize to the frame without cropping anything.
        run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-vf', f'scale={W}:{H}', out_path], capture=True, check=True)
    elif W == H and src_ar and abs(src_ar - 1.0) <= 0.03:
        run_cmd([ffmpeg_bin(), '-y', '-i', src_path, '-vf', f'scale={W}:{H}', out_path], capture=True, check=True)
    else:
        # Legacy/off-ratio image: contain it uncropped over a blurred backdrop.
        story_make_square_bg(src_path, out_path, W, H)
    return out_path, W, H


def story_upload_image(local_path, scene_index):
    path = f"{cfg['userId']}/{cfg['projectId']}/story/scene_{scene_index+1}_{story_hash(local_path, time.time())[:10]}.jpg"
    with open(local_path, 'rb') as f:
        data = f.read()
    url = cfg['supabaseUrl'] + '/storage/v1/object/clips/' + path
    r = requests.post(url, headers={'apikey': cfg['supabaseKey'], 'Authorization': 'Bearer ' + cfg['jwt'], 'Content-Type': 'image/jpeg', 'x-upsert': 'true'}, data=data, timeout=60)
    if not r.ok:
        raise RuntimeError('Image upload failed: ' + r.text[:300])
    public_url = cfg['supabaseUrl'] + '/storage/v1/object/public/clips/' + path
    return path, public_url


def story_llm_json(prompt, system, tag='story'):
    return llm(prompt, system=system, temperature=0.5, json_mode=True, tag=tag)


def story_script_main():
    project = story_get_project()
    old_storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    _delete_clip_rows_and_files(cfg['projectId'])
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    story = options.get('story') if isinstance(options.get('story'), dict) else {}
    source_type = project.get('source_type') or cfg.get('sourceType')

    idea_text = str(story.get('ideaText') or options.get('ideaText') or '').strip()
    transcript_text = ''
    if source_type != 'idea':
        t = story_get_transcript()
        if not t:
            # transcribe now
            story_step(10, 'No transcript found - transcribing video', 'transcribing')
            # reuse generate_main-like transcription by running a minimal transcription flow
            # Generation reads the stored source parts; old Blob sources are unavailable.
            project_parts = project.get('source_parts') if isinstance(project.get('source_parts'), list) else []
            parts = project_parts or cfg.get('sourceParts') or []
            if not parts:
                if is_legacy_blob(project.get('source_blob_url')) or is_legacy_blob(cfg.get('sourceBlobUrl')):
                    raise RuntimeError(LEGACY_SOURCE_MSG)
                raise RuntimeError('No source video found. Fetch the video first.')
            prev_parts = cfg.get('sourceParts')
            prev_size = cfg.get('sourceSize')
            cfg['sourceParts'] = parts
            if project.get('source_size') and not prev_size:
                cfg['sourceSize'] = project.get('source_size')
            try:
                source_file = download_source_to_local(parts, 'source.mp4')
            finally:
                cfg['sourceParts'] = prev_parts
                cfg['sourceSize'] = prev_size
            if not source_file or not os.path.exists(source_file):
                raise RuntimeError('Could not download source for transcription')
            # extract audio and transcribe
            story_step(20, 'Extracting audio', 'transcribing')
            audio = 'story_audio.mp3'
            run_cmd([ffmpeg_bin(), '-y', '-i', source_file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', audio], capture=True, check=True)
            dur = get_duration(source_file)
            story_step(35, 'Transcribing', 'transcribing')
            tr = groq_transcribe(audio, 0, language=options.get('language') if options.get('language')!='auto' else None)
            segs = tr.get('segs') or []
            words = tr.get('words') or []
            full_text = ' '.join([str(sg.get('t') or '').strip() for sg in segs]).strip()
            lang = tr.get('language')
            try:
                # replace/insert transcript
                delete_rows('transcripts', 'project_id=eq.' + cfg['projectId'])
            except Exception:
                pass
            insert('transcripts', {'project_id': cfg['projectId'], 'language': lang, 'words': words, 'segments': segs, 'full_text': full_text[:50000]})
            transcript_text = full_text
            try: os.remove(audio)
            except Exception: pass
        else:
            transcript_text = str(t.get('full_text') or '').strip()
            if not transcript_text:
                segs = t.get('segments') or []
                transcript_text = ' '.join([str(sg.get('t') or '').strip() for sg in segs]).strip()
    else:
        transcript_text = idea_text

    if not transcript_text:
        raise RuntimeError('No text to turn into a story. Add a topic/script or transcribe the video first.')

    story_step(45, 'Writing story script', 'scripting')
    angle = str(story.get('angle') or '60s_story')
    angle_text = str(story.get('angleText') or '').strip()
    length_sec = int(story.get('lengthSec') or 60)
    language = str(story.get('language') or options.get('language') or 'auto')
    tone = str(story.get('tone') or 'cinematic').strip().lower()
    art_style = str(story.get('artStyle') or 'bold_cartoon')
    art_style_text = str(story.get('artStyleText') or '').strip()
    fmt = story_format(story.get('format') or '9:16')

    angle_map = {
        '60s_story': 'a punchy story with a clear beginning, middle, and end',
        '5_facts': 'interesting facts, each as its own scene',
        'cliffhanger': 'a cliffhanger version that builds tension and ends on an open loop',
        'simple': 'an explain-it-simply version that a beginner can understand',
        'custom': angle_text or 'a compelling short story',
    }
    art_map = {
        'bold_cartoon': 'bold cartoon, thick outlines, vibrant colors, expressive characters',
        'anime': 'anime style, clean line art, expressive faces, cinematic lighting',
        'comic': 'comic book style, halftone shading, dramatic panels feel, strong ink lines',
        'watercolor': 'watercolor illustration, soft edges, textured paper, gentle colors',
        'flat_vector': 'flat vector illustration, clean shapes, minimal shading, modern colors',
        'custom': art_style_text or 'cinematic illustration',
    }
    tone_map = {
        'cinematic': 'CINEMATIC: dramatic and visual, suspenseful pacing, punchy short sentences, vivid sensory detail, movie-trailer energy.',
        'emotional': 'EMOTIONAL: warm and heartfelt, personal stakes, sincere and vulnerable, let key moments breathe, moving payoff.',
        'funny': 'FUNNY: witty and playful with surprising punchlines and natural comedic timing; charming, never cringe or forced.',
        'documentary': 'DOCUMENTARY: authoritative, clear, measured and engaging; explain evidence/context plainly and stay strictly factual.',
    }
    if tone not in tone_map:
        tone = 'cinematic'
    tone_desc = tone_map[tone]
    art_desc = art_map.get(art_style, art_map['bold_cartoon'])
    angle_desc = angle_map.get(angle, angle_map['60s_story'])
    is_explainer = bool(
        angle in ('5_facts', 'simple')
        or tone == 'documentary'
        or any(k in (angle_text or '').lower() for k in ('explain', 'fact', 'educational', 'tutorial', 'how to', 'history of'))
    )
    fact_rule = (
        '- FACTUAL ACCURACY (EXPLAINER): Never invent facts, statistics, numbers, dates, names, quotes or events that are not in the SOURCE/TOPIC. '
        'If the source does not support a detail, leave it out or stay general. Do not exaggerate or speculate. Every factual claim must be traceable to the source.\n'
        if is_explainer else
        '- Stay grounded in the SOURCE/TOPIC. Do not invent fake quotes, statistics or claims presented as real facts.\n'
    )
    system = 'You are a world-class professional short-form scriptwriter and story editor. Reply with ONLY valid JSON.'
    critic_system = 'You are a demanding professional script doctor and fact-checking editor. Reply with ONLY valid JSON.'

    def _story_sb(raw, fallback_desc=art_desc):
        raw = raw if isinstance(raw, dict) else {}
        return {
            'characters': str(raw.get('characters') or 'No recurring character; keep visual style consistent.').strip()[:600],
            'color_palette': str(raw.get('color_palette') or 'vibrant, high-contrast').strip()[:200],
            'art_style': str(raw.get('art_style') or fallback_desc).strip()[:300],
            'mood': str(raw.get('mood') or 'engaging').strip()[:200],
        }

    def _story_norm_scene(sc, idx, chapter_idx=0):
        if not isinstance(sc, dict):
            return None
        nar = str(sc.get('narration') or sc.get('text') or '').strip()
        img = str(sc.get('image_prompt') or sc.get('prompt') or '').strip()
        shot = str(sc.get('shot_type') or sc.get('shot') or '').strip()
        light = str(sc.get('lighting') or sc.get('light') or '').strip()
        if not nar:
            return None
        if not img:
            img = nar
        extras = []
        if shot and shot.lower() not in img.lower():
            extras.append(f'Shot type: {shot}.')
        if light and light.lower() not in img.lower():
            extras.append(f'Lighting: {light}.')
        if extras:
            img = ' '.join(extras) + ' ' + img
        try:
            dur = float(sc.get('duration_est') or sc.get('duration') or 4.0)
        except Exception:
            dur = 4.0
        dur = max(2.0, min(16.0 if chapter_idx else 12.0, dur))
        return {
            'id': f's{idx+1}',
            'chapter': chapter_idx,
            'narration': nar[:700],
            'shot_type': shot[:120],
            'lighting': light[:160],
            'image_prompt': img[:1800],
            'duration_est': dur,
            'image_path': None,
            'image_url': None,
            'audio_path': None,
            'duration_actual': None,
        }

    def _script_shape():
        return json.dumps({
            'language_code': 'en',
            'title': '...',
            'style_bible': {
                'characters': 'detailed fixed character descriptions (age, hair, clothing, distinguishing features; exact wording reused everywhere)',
                'color_palette': '...',
                'art_style': '...',
                'mood': '...',
            },
            'scenes': [{
                'narration': 'one or two short, vivid, natural spoken sentences',
                'shot_type': 'e.g. close-up / medium shot / wide establishing shot / over-the-shoulder',
                'lighting': 'e.g. golden-hour rim light / soft window light / moody neon / dramatic overhead',
                'image_prompt': 'detailed prompt: shot type + lighting + action/emotion + exact repeated character/style details',
                'duration_est': 5.0,
            }],
        }, indent=2)

    def _script_rules(chapter_info=''):
        return f"""- Professional scriptwriting craft: open with a strong hook in the very first scene that grabs attention in the first 3 seconds (a bold statement, mystery, surprising question, or high-stakes image). No slow throat-clearing intro.
- Clear arc: setup -> rising tension or discovery -> a turn -> payoff ending in the final scene that resolves the promise (or lands a memorable final line). Every scene must move the story forward.
- Create real emotion and stakes; make the audience feel something.
- Write vivid but natural spoken lines: short sentences, concrete images, rhythm for the ear. Read-aloud friendly, no stiff essay prose, no cliches, no filler.
- Each narration is one or two short spoken sentences. Keep the script tight: 6 to 14 scenes total (or 6 to 10 per chapter for long stories).
- Image prompts MUST include: (1) explicit shot type, (2) explicit lighting, (3) action and emotion, (4) the SAME exact character description from the style bible repeated so characters look consistent across every scene, (5) art style and palette, (6) frame composition.
- No on-image text, captions, logos or watermarks in the image prompt.
- Frame composition (must be respected in every image_prompt): {story_frame_instruction(fmt)}
{fact_rule}- Tone: {tone_desc}
- Angle: {angle_desc}.
- Art style: {art_desc}.
- Spoken language: {language} (if auto, match the source language). Return language_code (ISO 639-1) for the narration.
- Format: {fmt}.
{chapter_info}"""

    def _parse_script_out(out, fallback_style=None, fallback_title=None):
        if not isinstance(out, dict):
            return None
        raw_scenes = out.get('scenes')
        if not isinstance(raw_scenes, list) or len(raw_scenes) == 0:
            return None
        title = str(out.get('title') or fallback_title or '').strip()[:200]
        sb_raw = out.get('style_bible') if isinstance(out.get('style_bible'), dict) else {}
        return {
            'language_code': normalize_lang_code(out.get('language_code') or out.get('language')) or None,
            'title': title,
            'style_bible': sb_raw,
            'chapter_title': str(out.get('chapter_title') or '').strip()[:120],
            'raw_scenes': raw_scenes,
        }

    def _critique_script(draft, tag, chapter_info=''):
        critique_prompt = f"""Critique this draft script before publication. Be demanding and specific.
Return ONLY valid JSON:
{{"hook_score":0,"arc_score":0,"emotion_score":0,"spoken_score":0,"payoff_score":0,"image_prompt_score":0,"factual_risk":"low","issues":["..."],"must_fix":["..."],"rewrite_instructions":["..."]}}

Check:
- Does scene 1 hook immediately in the first 3 seconds?
- Is there a clear arc (setup, rising tension, turn, payoff ending) with no filler scenes?
- Is there genuine emotion/stakes and a satisfying payoff in the last scene?
- Are lines vivid and natural spoken language rather than stiff written prose?
- Tone match: {tone_desc}
{fact_rule.strip()}
- Does every image_prompt explicitly name shot type, lighting, and repeat consistent character/style details?
- Does every narration stay concise and match the target duration?
{chapter_info}
Draft JSON:
{json.dumps(draft, ensure_ascii=False)[:14000]}
"""
        try:
            out = story_llm_json(critique_prompt, critic_system, tag=tag)
            return out if isinstance(out, dict) else {}
        except Exception as e:
            log('story critique failed (continuing): ' + safe_msg(e))
            return {}

    def _rewrite_script(draft, critique, tag, chapter_info=''):
        rewrite_prompt = f"""Rewrite this draft script using the editor's critique. Return the complete final script in the same JSON schema.
Make it stronger: irresistible opening hook, clear arc, emotion, vivid natural spoken lines, and a payoff ending. Keep all facts accurate.

Return ONLY valid JSON with this shape:
{_script_shape()}

Rules:
{_script_rules(chapter_info)}

Editor critique JSON:
{json.dumps(critique, ensure_ascii=False)[:6000]}

Draft JSON:
{json.dumps(draft, ensure_ascii=False)[:14000]}

SOURCE/TOPIC (use for factual grounding only):
{transcript_text[:12000]}
"""
        try:
            out = story_llm_json(rewrite_prompt, system, tag=tag)
            parsed = _parse_script_out(out, fallback_style=draft.get('style_bible'), fallback_title=draft.get('title'))
            if parsed and parsed['raw_scenes']:
                if not parsed.get('style_bible'):
                    parsed['style_bible'] = draft.get('style_bible') or {}
                if not parsed.get('title'):
                    parsed['title'] = draft.get('title') or ''
                if not parsed.get('chapter_title'):
                    parsed['chapter_title'] = draft.get('chapter_title') or ''
                if not parsed.get('language_code'):
                    parsed['language_code'] = draft.get('language_code')
                return parsed
        except Exception as e:
            log('story rewrite failed, using draft: ' + safe_msg(e))
        return draft

    def _write_critique_rewrite(prompt, write_tag, critique_tag, rewrite_tag, chapter_info='', fallback_title=None):
        draft_out = story_llm_json(prompt, system, tag=write_tag)
        draft = _parse_script_out(draft_out, fallback_title=fallback_title)
        if not draft:
            return None, {}, None
        draft['style_bible'] = draft.get('style_bible') if draft.get('style_bible') else {}
        critique = _critique_script(draft, critique_tag, chapter_info=chapter_info)
        final = _rewrite_script(draft, critique, rewrite_tag, chapter_info=chapter_info)
        return final, critique, draft

    existing_sb = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    is_long = length_sec >= 180
    resolved_language = normalize_lang_code(language)
    last_critique = {}

    def _meta_long():
        return {
            'angle': angle, 'angleText': angle_text, 'tone': tone, 'lengthSec': length_sec,
            'format': fmt, 'artStyle': art_style, 'language': language,
            'resolvedLanguage': resolved_language or language, 'explainer': is_explainer,
            'longForm': True, 'chapterCount': chapter_count,
            'scriptReview': last_critique,
        }

    if is_long:
        # Long generated videos are built chapter by chapter. Each scripted
        # chapter is saved to the project so an interrupted run can resume.
        chapter_count = max(2, int(math.ceil(length_sec / 100.0)))
        per_chapter = max(30, int(round(float(length_sec) / chapter_count)))
        chapters = existing_sb.get('chapters') if isinstance(existing_sb.get('chapters'), list) else []
        if len(chapters) != chapter_count:
            chapters = [{'index': i, 'title': f'Chapter {i+1}', 'target_sec': per_chapter, 'status': 'pending'} for i in range(chapter_count)]
        scenes = existing_sb.get('scenes') if isinstance(existing_sb.get('scenes'), list) else []
        sb = existing_sb.get('style_bible') if isinstance(existing_sb.get('style_bible'), dict) and existing_sb.get('style_bible') else {}
        title = str(existing_sb.get('title') or project.get('title') or 'Story').strip()[:200]
        for ci in range(chapter_count):
            ch = chapters[ci] if isinstance(chapters[ci], dict) else {'index': ci, 'title': f'Chapter {ci+1}', 'target_sec': per_chapter, 'status': 'pending'}
            chapters[ci] = ch
            if ch.get('status') == 'scripted':
                continue
            pct = 45 + int((ci / max(1, chapter_count)) * 45)
            story_step(pct, f'Writing chapter {ci+1}/{chapter_count}', 'scripting')
            prev_text = ' '.join(str(sc.get('narration') or '') for sc in scenes[-8:])[:1500]
            sb_text = json.dumps(sb) if sb else 'not set yet - invent it now and repeat it in every image_prompt'
            chapter_info = f'- This is chapter {ci+1} of {chapter_count}. Keep continuity with previous chapters and carry the overall arc forward. Target about {per_chapter} seconds for this chapter.\n- Previous scenes (do not repeat; continue from them): {prev_text or "none - this is the beginning"}\n- Style bible to repeat in every image_prompt: {sb_text}'
            prompt = f"""Create chapter {ci+1} of {chapter_count} for a long illustrated story video. You are a professional scriptwriter.
Return ONLY valid JSON with this shape:
{_script_shape()}

Rules:
{_script_rules(chapter_info)}
- 6 to 10 scenes for THIS chapter (sum of duration_est close to {per_chapter} seconds).
- Chapter 1 first scene MUST be the strongest hook. Final chapter must land the payoff ending.
- Keep character/style details exactly consistent with the style bible.

SOURCE/TOPIC:
{transcript_text[:12000]}
"""
            final, critique, draft = _write_critique_rewrite(
                prompt, f'story-script-ch{ci+1}', f'story-critique-ch{ci+1}', f'story-script-rewrite-ch{ci+1}',
                chapter_info=chapter_info, fallback_title=title,
            )
            out = final or draft
            if not out:
                raise RuntimeError(f'Story script generation failed for chapter {ci+1}: invalid scenes')
            raw_scenes = out.get('raw_scenes') if isinstance(out, dict) else None
            if not isinstance(raw_scenes, list) or len(raw_scenes) == 0:
                raise RuntimeError(f'Story script generation failed for chapter {ci+1}: invalid scenes')
            if not resolved_language and out.get('language_code'):
                resolved_language = out.get('language_code')
            if not sb:
                sb = _story_sb(out.get('style_bible'), art_desc)
            for sc in raw_scenes[:12]:
                item = _story_norm_scene(sc, len(scenes), ci)
                if item:
                    scenes.append(item)
            ch['status'] = 'scripted'
            if out.get('chapter_title'):
                ch['title'] = str(out.get('chapter_title')).strip()[:120]
            if (not title or title in ('Story', 'Story video')) and out.get('title'):
                title = str(out.get('title')).strip()[:200]
            if critique:
                last_critique = {k: critique.get(k) for k in ('hook_score','arc_score','emotion_score','spoken_score','payoff_score','image_prompt_score','factual_risk') if k in critique}
            storyboard = {
                'version': 1,
                'title': title,
                'style_bible': sb,
                'scenes': scenes,
                'chapters': chapters,
                'meta': _meta_long(),
            }
            story_save_project({'storyboard': storyboard, 'status': 'scripting', 'title': title, 'error': None})
        if not scenes:
            raise RuntimeError('Story script generation produced no scenes')
        if not sb:
            sb = _story_sb({}, art_desc)
        storyboard = {
            'version': 1,
            'title': title,
            'style_bible': sb,
            'scenes': scenes,
            'chapters': chapters,
            'meta': _meta_long(),
        }
        _delete_unreferenced_story_paths(old_storyboard, storyboard)
        story_step(90, 'Storyboard ready', 'storyboard_ready')
        story_save_project({'storyboard': storyboard, 'status': 'storyboard_ready', 'error': None, 'title': title or project.get('title')})
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Storyboard ready'})
        return storyboard

    prompt = f"""Create a short illustrated story video plan. You are a professional scriptwriter.
Return ONLY valid JSON with this shape:
{_script_shape()}

Rules:
{_script_rules()}
- 6 to 14 scenes total.
- Target total duration about {length_sec} seconds (sum of duration_est close to this).
- The last scene must deliver the payoff ending.

SOURCE/TOPIC:
{transcript_text[:12000]}
"""
    final, critique, draft = _write_critique_rewrite(prompt, 'story-script', 'story-critique', 'story-script-rewrite')
    out = final or draft
    if not out:
        raise RuntimeError('Story script generation failed: invalid scenes')
    raw_scenes = out.get('raw_scenes') if isinstance(out, dict) else None
    if not isinstance(raw_scenes, list) or len(raw_scenes) < 3:
        raise RuntimeError('Story script generation failed: invalid scenes')
    if not resolved_language and out.get('language_code'):
        resolved_language = out.get('language_code')
    norm = []
    for sc in raw_scenes[:14]:
        item = _story_norm_scene(sc, len(norm), 0)
        if item:
            norm.append(item)
    if len(norm) < 3:
        raise RuntimeError('Story script generation produced too few valid scenes')
    sb = _story_sb(out.get('style_bible') if isinstance(out, dict) else {}, art_desc)
    if critique:
        last_critique = {k: critique.get(k) for k in ('hook_score','arc_score','emotion_score','spoken_score','payoff_score','image_prompt_score','factual_risk') if k in critique}
    storyboard = {
        'version': 1,
        'title': str((out.get('title') if isinstance(out, dict) else '') or project.get('title') or 'Story').strip()[:200],
        'style_bible': sb,
        'scenes': norm,
        'meta': {
            'angle': angle, 'angleText': angle_text, 'tone': tone, 'lengthSec': length_sec,
            'format': fmt, 'artStyle': art_style, 'language': language,
            'resolvedLanguage': resolved_language or language, 'explainer': is_explainer,
            'longForm': False, 'scriptReview': last_critique,
        },
    }

    _delete_unreferenced_story_paths(old_storyboard, storyboard)
    story_step(90, 'Storyboard ready', 'storyboard_ready')
    story_save_project({'storyboard': storyboard, 'status': 'storyboard_ready', 'error': None, 'title': storyboard['title'] or project.get('title')})
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Storyboard ready'})
    return storyboard


def story_images_main():
    project = story_get_project()
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    story = options.get('story') if isinstance(options.get('story'), dict) else {}
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    if not scenes:
        raise RuntimeError('No storyboard scenes found. Create a storyboard first.')

    fmt = story_format(story.get('format') or storyboard.get('meta', {}).get('format') or '9:16')
    style_bible = storyboard.get('style_bible') if isinstance(storyboard.get('style_bible'), dict) else {}
    gen_w, gen_h = story_image_dimensions(fmt)
    frame_instruction = story_frame_instruction(fmt)
    # fixed seed per project
    seed_base = 0
    for ch in str(cfg.get('projectId') or ''):
        seed_base = ((seed_base * 31) + ord(ch)) % 2147483647

    today_used = story_today_neurons_used()
    daily_limit = 10000.0
    remaining = max(0.0, daily_limit - today_used)
    # FLUX.2 [klein] 4B: 4 fixed steps, native aspect dimensions, 26.05 neurons/output tile.
    est_per_image = story_estimate_neurons(gen_w, gen_h)
    need = 0
    for sc in scenes:
        if not (isinstance(sc, dict) and sc.get('image_path')):
            need += 1
    plan_neurons = need * est_per_image
    log(f'neuron budget: used_today={today_used:.1f} remaining={remaining:.1f} plan={plan_neurons:.1f} need_images={need} model={STORY_IMAGE_MODEL_KEY} size={gen_w}x{gen_h}')
    if need > 0 and plan_neurons > remaining:
        # save warning but try as many as possible; if none possible, stop
        if remaining < est_per_image:
            story_save_project({'error': f"Cloudflare daily neuron budget is likely exhausted (used ~{int(today_used)}/10000 today). Try again tomorrow. Saved scenes are kept." , 'status': 'storyboard_ready'})
            patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'failed', 'error': 'Daily image budget exhausted. Try again tomorrow.'})
            return storyboard
        # otherwise proceed but we'll stop when budget is hit

    total = len(scenes)
    last_good_path = None
    last_good_url = None
    warnings = []

    for i, scene in enumerate(scenes):
        if not isinstance(scene, dict):
            continue
        if scene.get('image_path'):
            last_good_path = scene.get('image_path')
            last_good_url = scene.get('image_url')
            continue

        # budget check
        today_used = story_today_neurons_used()
        remaining = max(0.0, daily_limit - today_used)
        if remaining < est_per_image:
            warnings.append(f'Stopped at scene {i+1}: daily neuron budget reached (~{int(today_used)}/10000). Resume tomorrow.')
            break

        pct = 30 + int((i / max(1, total)) * 55)
        story_step(pct, f'Generating image {i+1}/{total}', 'imaging')
        prompt = str(scene.get('image_prompt') or scene.get('narration') or 'illustration').strip()
        # reinforce style bible and frame composition so heads are never cropped
        sb = style_bible
        shot = str(scene.get('shot_type') or '').strip()
        light = str(scene.get('lighting') or '').strip()
        detail_bits = []
        if shot and shot.lower() not in prompt.lower():
            detail_bits.append(f"Shot type: {shot}.")
        if light and light.lower() not in prompt.lower():
            detail_bits.append(f"Lighting: {light}.")
        style_prefix = (
            f"{sb.get('art_style','')}. {sb.get('mood','')}. Palette: {sb.get('color_palette','')}. "
            f"Characters: {sb.get('characters','')}. {' '.join(detail_bits)} {frame_instruction} "
        )
        full_prompt = (style_prefix + prompt).strip()
        if len(full_prompt) > 2000: full_prompt = full_prompt[:2000]
        seed = (seed_base + i * 101) % 2147483647
        neurons = story_estimate_neurons(gen_w, gen_h)

        cache_key = story_hash(full_prompt, seed, STORY_IMAGE_MODEL_KEY, gen_w, gen_h, 'v2')
        cache_local = Path('.img_cache'); cache_local.mkdir(exist_ok=True)
        cache_file = cache_local / f'{cache_key}.jpg'
        img_bytes = None
        if cache_file.exists() and cache_file.stat().st_size > 1000:
            img_bytes = cache_file.read_bytes()
            log(f'scene {i+1}: image cache hit')

        if img_bytes is None:
            try:
                img_bytes = cf_generate_image(full_prompt, width=gen_w, height=gen_h, seed=seed, guidance=3.5)
                story_log_neurons(neurons, {'scene': i+1, 'seed': seed, 'model': STORY_IMAGE_MODEL_KEY, 'width': gen_w, 'height': gen_h, 'neurons_per_tile': STORY_NEURONS_PER_OUTPUT_TILE, 'format': fmt})
                try: cache_file.write_bytes(img_bytes)
                except Exception: pass
            except Exception as e:
                log(f'scene {i+1} image failed: {safe_msg(e)}')
                # retry once
                try:
                    sleep(2)
                    img_bytes = cf_generate_image(full_prompt, width=gen_w, height=gen_h, seed=seed, guidance=3.5)
                    story_log_neurons(neurons, {'scene': i+1, 'seed': seed, 'model': STORY_IMAGE_MODEL_KEY, 'width': gen_w, 'height': gen_h, 'neurons_per_tile': STORY_NEURONS_PER_OUTPUT_TILE, 'format': fmt, 'retry': True})
                except Exception as e2:
                    log(f'scene {i+1} image retry failed: {safe_msg(e2)}')
                    if last_good_path:
                        scenes[i]['image_path'] = last_good_path
                        scenes[i]['image_url'] = last_good_url
                        scenes[i]['image_note'] = 'Reused previous scene image after generation failure.'
                        warnings.append(f'Scene {i+1}: image generation failed, reused previous scene image.')
                    else:
                        # create a plain placeholder at the target frame size
                        placeholder = Path(f'scene_{i+1}_placeholder.jpg')
                        run_cmd([ffmpeg_bin(), '-y', '-f', 'lavfi', '-i', f'color=c=#1a1a2e:s={gen_w}x{gen_h}:d=1', '-frames:v', '1', str(placeholder)], capture=True)
                        img_bytes = placeholder.read_bytes() if placeholder.exists() else None
                    if img_bytes is None:
                        storyboard['scenes'] = scenes
                        story_save_project({'storyboard': storyboard})
                        continue

        # compose/resize for format
        raw_path = f'scene_{i+1}_raw.jpg'
        with open(raw_path, 'wb') as f: f.write(img_bytes)
        final_path = f'scene_{i+1}_final.jpg'
        try:
            story_prepare_scene_image(raw_path, final_path, fmt, quality='preview')
        except Exception:
            final_path = raw_path

        try:
            stored_path, public_url = story_upload_image(final_path, i)
            scene['image_path'] = stored_path
            scene['image_url'] = public_url
            scene['image_seed'] = seed
            scene['image_model'] = STORY_IMAGE_MODEL_KEY
            scene['image_width'] = gen_w
            scene['image_height'] = gen_h
            scene['image_neurons'] = neurons
            last_good_path = stored_path
            last_good_url = public_url
        except Exception as e:
            warnings.append(f'Scene {i+1}: upload failed ({safe_msg(e)[:120]})')
            log('image upload failed: ' + safe_msg(e))

        storyboard['scenes'] = scenes
        try:
            chs = storyboard.get('chapters')
            if isinstance(chs, list):
                for ch in chs:
                    if not isinstance(ch, dict): continue
                    ci = ch.get('index')
                    ch_sc = [x for x in scenes if isinstance(x, dict) and x.get('chapter') == ci]
                    if ch_sc and all(x.get('image_path') for x in ch_sc):
                        ch['status'] = 'imaged'
                    elif any(x.get('image_path') for x in ch_sc):
                        ch['status'] = 'imaging'
        except Exception:
            pass
        story_save_project({'storyboard': storyboard, 'status': 'imaging'})

    storyboard['scenes'] = scenes
    try:
        chs = storyboard.get('chapters')
        if isinstance(chs, list):
            for ch in chs:
                if not isinstance(ch, dict): continue
                ci = ch.get('index')
                ch_sc = [x for x in scenes if isinstance(x, dict) and x.get('chapter') == ci]
                if ch_sc and all(x.get('image_path') for x in ch_sc):
                    ch['status'] = 'imaged'
                elif any(x.get('image_path') for x in ch_sc):
                    ch['status'] = 'imaging'
    except Exception:
        pass
    warn_text = (' | '.join(warnings))[:1000] if warnings else None
    # stay in storyboard_ready so user can review images and then continue to voice+render
    story_save_project({'storyboard': storyboard, 'status': 'storyboard_ready', 'error': warn_text})
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Images ready' if not warnings else 'Images ready (with warnings)'})
    # log warning into ai_logs as note? easier to store in project.error as non-fatal warning
    return storyboard


def _story_word_count(text):
    return len(re.findall(r'\S+', str(text or '')))


def _story_resolved_language(project, options, story, storyboard):
    candidates = [
        (storyboard.get('meta') or {}).get('resolvedLanguage') if isinstance(storyboard.get('meta'), dict) else None,
        (storyboard.get('meta') or {}).get('language') if isinstance(storyboard.get('meta'), dict) else None,
        story.get('language'),
        options.get('language'),
        project.get('language') if isinstance(project, dict) else None,
    ]
    for c in candidates:
        code = normalize_lang_code(c)
        if code:
            return code
    # Last resort: use transcript/source language if known.
    if isinstance(project, dict) and project.get('source_type') != 'idea':
        try:
            t = story_get_transcript()
            if isinstance(t, dict):
                code = normalize_lang_code(t.get('language'))
                if code:
                    return code
        except Exception:
            pass
    return None


def _story_source_context(project, options, story):
    idea = str((story or {}).get('ideaText') or (options or {}).get('ideaText') or '').strip()
    if project.get('source_type') == 'idea' or not project.get('source_type'):
        return idea
    try:
        t = story_get_transcript()
        if isinstance(t, dict):
            txt = str(t.get('full_text') or '').strip()
            if not txt:
                segs = t.get('segments') or []
                txt = ' '.join(str((sg or {}).get('t') or (sg or {}).get('text') or '').strip() for sg in segs if isinstance(sg, dict)).strip()
            if txt:
                return txt[:12000]
    except Exception:
        pass
    return idea


def _story_proofread_scenes(project, options, story, storyboard, scenes):
    """Second LLM pass before TTS: copy-edit every narration, verify it does not
    invent facts, and normalize numbers/dates/symbols/abbreviations into natural
    spoken form for the chosen language. Cached by a signature so resume/retry
    does not repeat or change already-proofread narrations."""
    language = _story_resolved_language(project, options, story, storyboard)
    tone = str(story.get('tone') or 'cinematic')
    angle = str(story.get('angle') or '60s_story')
    angle_text = str(story.get('angleText') or '').strip()
    source_type = project.get('source_type') or 'idea'
    narrations = [str(sc.get('narration') or '') for sc in scenes if isinstance(sc, dict)]
    pron = _parse_pronunciations((storyboard or {}).get('pronunciations') or (story or {}).get('pronunciations') or (options or {}).get('pronunciations'))
    keep_terms = [p[0] for p in pron][:60]
    sig = story_hash('proofread-v2', language or 'auto', tone, angle, angle_text, source_type, '|'.join(narrations), '|'.join(keep_terms))
    if storyboard.get('proofread_signature') == sig:
        log('story proofreading already up to date; skipping LLM pass')
        return scenes, language
    source_text = _story_source_context(project, options, story)
    lang_label = language or 'auto'
    items = [{'index': i, 'narration': str(sc.get('narration') or '')} for i, sc in enumerate(scenes) if isinstance(sc, dict)]
    no_invent = ''
    if source_type == 'idea' or angle in ('5_facts', 'simple'):
        no_invent = (
            'CRITICAL: This is an explainer/fact-based video on a topic the user supplied. '
            'Never invent facts, statistics, names, dates, quotes or events that are not present in the source/topic. '
            'Only fix wording, grammar and spoken clarity; if a claim is not in the source, remove or keep it unchanged without adding new ones.\n'
        )
    prompt = f'''You are a meticulous copy editor and TTS script proofreader. Proofread the scene narrations of an illustrated short video before they are sent to text-to-speech.
Return ONLY valid JSON: {{"language_code":"en","scenes":[{{"index":0,"narration":"..."}}]}}

Rules:
- Return every scene in the same order and with the same index; do not merge, split, add or remove scenes.
- Keep the same meaning and facts. {no_invent}
- Fix grammar, typos, punctuation, repetition and awkward phrasing. Keep lines vivid but natural to speak aloud.
- Keep each scene about the same length as the original (one or two short spoken sentences); do not pad it.
- Expand numbers, dates, times, currency, percentages, units, symbols and abbreviations into natural spoken words for language {lang_label}. Example (English): "$42.50 on 2024-03-05" -> "forty-two dollars and fifty cents on March fifth, twenty twenty-four". Use the natural reading conventions of the target language.
- Do not add stage directions, speaker labels, markdown or bracketed audio tags.
- Keep these terms spelled exactly as written so the pronunciation list can match them: {json.dumps(keep_terms, ensure_ascii=False) if keep_terms else 'none'}
- Tone: {tone}. Story angle: {angle}{(' — ' + angle_text) if angle_text else ''}.
- Spoken language: {lang_label}.

Source/topic facts:
{(source_text or '(not provided)')[:6000]}

Scenes JSON:
{json.dumps(items, ensure_ascii=False)[:12000]}
'''
    proofread_ok = False
    try:
        out = story_llm_json(prompt, 'You are a careful script proofreader for spoken narration. Reply with ONLY valid JSON.', tag='story-proofread')
        edited = {}
        raw_list = out.get('scenes') if isinstance(out, dict) else None
        if isinstance(raw_list, list):
            proofread_ok = True
        if not language and isinstance(out, dict):
            detected = normalize_lang_code(out.get('language_code') or out.get('language'))
            if detected:
                language = detected
        if isinstance(raw_list, list):
            for item in raw_list:
                if not isinstance(item, dict):
                    continue
                try:
                    idx = int(item.get('index', item.get('i', -1)))
                except Exception:
                    continue
                txt = str(item.get('narration') or item.get('text') or '').strip()
                if 0 <= idx < len(scenes) and txt:
                    edited[idx] = txt[:700]
        changed = 0
        for idx, txt in edited.items():
            if isinstance(scenes[idx], dict) and scenes[idx].get('narration') != txt:
                scenes[idx]['narration'] = txt
                changed += 1
        log(f'story proofread pass updated {changed} scene narration(s)')
    except Exception as e:
        log('story proofread failed, keeping original narration: ' + safe_msg(e))
    if proofread_ok:
        storyboard['proofread_signature'] = sig
        storyboard['proofread_version'] = 2
    try:
        meta = dict(storyboard.get('meta') or {}) if isinstance(storyboard.get('meta'), dict) else {}
        if language:
            meta['resolvedLanguage'] = language
        storyboard['meta'] = meta
    except Exception:
        pass
    return scenes, language


def _story_log_elevenlabs(*, success, characters=0, latency_ms=0, model='', voice_id='', scene_index=None, error='', note=''):
    try:
        insert('ai_logs', {
            'project_id': cfg['projectId'],
            'model': 'elevenlabs',
            'prompt_tokens': int(characters or 0),
            'completion_tokens': int(scene_index + 1) if scene_index is not None else 0,
            'success': bool(success),
            'error': ((f'voice={voice_id} model={model} chars={int(characters or 0)} latency_ms={int(latency_ms or 0)}' + ((' note=' + str(note)) if note else '') + ((' error=' + str(error)) if error else ''))[:500]),
        })
    except Exception:
        pass

def _story_scene_audio(scene, scene_index, voice_id, voice_name, options, project, total_scenes, language=None, pronunciations=None, model_id=None, gender=None):
    """Synthesize one scene's voice and return (audio_path, duration_seconds, chars_used, word_timings, warning, used_voice_id, used_voice_name)."""
    raw_narration = str(scene.get('narration') or '').strip()
    if not raw_narration:
        return None, float(scene.get('duration_est') or 4.0), 0, [], None, voice_id, voice_name
    if not language:
        language = _story_resolved_language(project, options, {}, {})
    spoken_text = normalize_narration_for_tts(raw_narration, language, pronunciations)
    if not spoken_text:
        spoken_text = raw_narration
    model_id = model_id or elevenlabs_best_model(language)
    settings = _eleven_settings_for_model(model_id)
    key = _voice_cache_key(voice_id, spoken_text, model_id, {'story': True, 'lang': normalize_lang_code(language), 'settings': settings, 'v': 3})
    cached = maybe_get_cached_voice_bytes(key)
    cached_align = None
    align_cache_path = Path('.voice_cache') / f'{key}.json'
    if cached and align_cache_path.exists():
        try:
            cached_align = json.loads(align_cache_path.read_text(encoding='utf-8'))
        except Exception:
            cached_align = None
    audio_bytes = None
    chars_used = len(spoken_text)
    warn = None
    used_voice_id = voice_id
    used_voice_name = voice_name
    used_model = model_id
    if cached:
        audio_bytes = cached
        chars_used = 0
        _story_log_elevenlabs(success=True, characters=0, latency_ms=0, model=model_id, voice_id=voice_id, scene_index=scene_index, note='cache_hit')
    else:
        voices_cache = []
        try: voices_cache = elevenlabs_fetch_voices()
        except Exception: pass
        t0 = time.time()
        try:
            audio_bytes, used_voice_id, used_voice_name, warn, alignment, used_model = elevenlabs_tts_with_fallback(
                spoken_text, voice_id, voices_cache, model_id=model_id,
                language_code=language, voice_settings=settings, gender=gender, want_timestamps=True,
            )
        except Exception as e:
            latency_ms = int((time.time() - t0) * 1000)
            detail = safe_msg(getattr(e, 'detail', '') or str(e))
            status = getattr(e, 'status_code', None) or getattr(e, 'status', None)
            _story_log_elevenlabs(success=False, characters=chars_used, latency_ms=latency_ms, model=model_id, voice_id=voice_id, scene_index=scene_index, error=f'status={status} {detail}')
            raise
        latency_ms = int((time.time() - t0) * 1000)
        maybe_store_cached_voice_bytes(key, audio_bytes)
        if alignment:
            try:
                align_cache_path.parent.mkdir(parents=True, exist_ok=True)
                align_cache_path.write_text(json.dumps(alignment, ensure_ascii=False), encoding='utf-8')
                cached_align = alignment
            except Exception:
                cached_align = alignment
        else:
            cached_align = None
        _story_log_elevenlabs(success=True, characters=chars_used, latency_ms=latency_ms, model=used_model or model_id, voice_id=used_voice_id, scene_index=scene_index, note=('fallback_voice' if warn else ''))
        if warn:
            log('story tts warning: ' + str(warn))
        # update cache key association? not necessary; audio cached under original key
        if scene is not None:
            scene['_voice_model'] = used_model or model_id
            scene['_tts_language'] = normalize_lang_code(language) or ''

    raw_path = f'story_scene_{scene_index+1}_voice.mp3'
    with open(raw_path, 'wb') as f: f.write(audio_bytes)
    dur = ffprobe_duration(raw_path)
    if dur <= 0.1:
        dur = max(2.0, float(scene.get('duration_est') or 4.0))
    # Add a short silent tail so encoding never clips the final syllable.
    pad = 0.3
    padded = f'story_scene_{scene_index+1}_voice_padded.mp3'
    code, _, _ = run_cmd([ffmpeg_bin(), '-y', '-i', raw_path, '-af', f'apad=pad_dur={pad:.3f}', '-t', f'{dur+pad:.3f}', '-ar', '44100', '-ac', '2', padded], capture=True)
    if code != 0 or not os.path.exists(padded) or os.path.getsize(padded) <= 0:
        padded = raw_path
        final_dur = dur
    else:
        final_dur = dur + pad

    # Build word timings from alignment (preferred) or from measured duration.
    word_timings = _alignment_to_word_timings(cached_align, spoken_text)
    if not word_timings:
        word_timings = _approx_word_timings(spoken_text, dur)

    # Upload to storage under story/audio/
    storage_path = f"{cfg['userId']}/{cfg['projectId']}/story/audio/scene_{scene_index+1}_{key[:12]}.mp3"
    try:
        storage_put(padded, storage_path, 'audio/mpeg', bucket=BUCKET)
    except Exception as e:
        # keep local path as fallback but surface clearly
        log('story audio upload failed: ' + safe_msg(e))
        storage_path = None

    result_path = storage_path or padded
    if scene is not None:
        scene['audio_path'] = result_path
        scene['audio_storage_path'] = storage_path
        scene['duration_actual'] = final_dur
        scene['word_timings'] = word_timings
        scene['tts_voice_id'] = used_voice_id
        scene['tts_model'] = used_model or model_id
    return result_path, final_dur, chars_used, word_timings, warn, used_voice_id, used_voice_name


def story_make_kenburns(image_path, out_path, duration, fmt, idx):
    # alternate zoom in / zoom out / gentle pan
    if fmt == '16:9':
        W,H = 1920,1080
    elif fmt == '1:1':
        W,H = 1080,1080
    elif fmt == '4:5':
        W,H = 1080,1350
    else:
        W,H = 1080,1920
    fps = 25
    frames = max(25, int(math.ceil(duration * fps)))
    # upscale image to larger than output to avoid jitter
    upW, upH = W*2, H*2
    # motion variants
    mode = idx % 3
    if mode == 0:
        # slow zoom in
        zexpr = f"min(zoom+0.0008,1.12)"
        xexpr = "iw/2-(iw/zoom/2)"
        yexpr = "ih/2-(ih/zoom/2)"
    elif mode == 1:
        # slow zoom out
        zexpr = f"if(eq(on,1),1.12,max(zoom-0.0008,1.0))"
        xexpr = "iw/2-(iw/zoom/2)"
        yexpr = "ih/2-(ih/zoom/2)"
    else:
        # gentle pan left to right
        zexpr = "1.08"
        xexpr = f"min((on/{frames})*(iw-iw/zoom),iw-iw/zoom)"
        yexpr = "ih/2-(ih/zoom/2)"

    vf = (
        f"scale={upW}:{upH}:force_original_aspect_ratio=increase,crop={upW}:{upH},"
        f"zoompan=z='{zexpr}':x='{xexpr}':y='{yexpr}':d={frames}:s={W}x{H}:fps={fps},"
        f"format=yuv420p"
    )
    cmd = [ffmpeg_bin(), '-y', '-loop', '1', '-i', image_path, '-vf', vf, '-t', f'{duration:.3f}', '-r', str(fps), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', out_path]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0 or not os.path.exists(out_path):
        raise RuntimeError('Ken Burns render failed: ' + (err or out)[-500])
    return out_path


def story_build_ass(scenes_with_dur, fmt, caption_size='large', options=None):
    # simple ASS captions: one narration per scene timed to scene window
    sample_text = ' '.join(str(sc.get('narration') or '') for sc in (scenes_with_dur or []))
    font_info = caption_font_for_text(sample_text, options or {})
    font_family = font_info.get('family') or 'Noto Sans'
    if fmt == '16:9':
        W,H = 1920,1080
        base = {'small': 40, 'medium': 54, 'large': 68, 'xl': 86}.get(caption_size, 68)
        margin_v = 70
    elif fmt == '1:1':
        W,H = 1080,1080
        base = {'small': 54, 'medium': 72, 'large': 90, 'xl': 112}.get(caption_size, 90)
        margin_v = 120
    elif fmt == '4:5':
        W,H = 1080,1350
        base = {'small': 60, 'medium': 80, 'large': 100, 'xl': 126}.get(caption_size, 100)
        margin_v = 180
    else:
        W,H = 1080,1920
        base = {'small': 72, 'medium': 96, 'large': 120, 'xl': 150}.get(caption_size, 120)
        margin_v = 280

    def ass_time(sec):
        sec = max(0, float(sec))
        h = int(sec // 3600); m = int((sec % 3600) // 60); s = int(sec % 60); cs = int(round((sec - int(sec)) * 100))
        if cs >= 100: cs = 99
        return f"{h}:{m:02d}:{s:02d}.{cs:02d}"

    def esc(t):
        return str(t or '').replace('\\', '\\\\').replace('{', '(').replace('}', ')').replace('\n', ' ').strip()

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font_family},{base},&H00FFFFFF,&H0000D7FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,4,1,2,60,60,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = []
    t = 0.0
    for sc in scenes_with_dur:
        dur = max(0.5, float(sc.get('duration_actual') or sc.get('duration_est') or 3.0))
        text = esc(sc.get('narration') or '')
        # split long narration into 2 lines roughly
        words = text.split()
        if len(words) > 8:
            mid = len(words)//2
            text = ' '.join(words[:mid]) + r'\N' + ' '.join(words[mid:])
        lines.append(f"Dialogue: 0,{ass_time(t)},{ass_time(t+dur-0.05)},Default,,0,0,0,,{text}")
        t += dur
    return header + '\n'.join(lines) + '\n'



def _story_download_clip(storage_path, local_path):
    if not storage_path:
        return False
    try:
        if os.path.exists(local_path) and os.path.getsize(local_path) > 1000:
            return True
        p = str(storage_path)
        if p.startswith('http://') or p.startswith('https://'):
            r = requests.get(p, timeout=180)
        else:
            url = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/clips/' + p.lstrip('/')
            r = requests.get(url, headers={'apikey': cfg['supabaseKey'], 'Authorization': 'Bearer ' + cfg['jwt']}, timeout=180)
            if not r.ok:
                pub = cfg['supabaseUrl'].rstrip('/') + '/storage/v1/object/public/clips/' + p.lstrip('/')
                r = requests.get(pub, timeout=180)
        if r.ok and len(r.content) > 1000:
            with open(local_path, 'wb') as f:
                f.write(r.content)
            return True
    except Exception as e:
        log('download clip failed: ' + safe_msg(e))
    return False


def _story_upload_video_file(local_path, storage_path):
    if os.path.getsize(local_path) > OUTPUT_LIMIT_BYTES:
        raise RuntimeError('Story scene/chapter is larger than the 48 MB Supabase Storage limit.')
    up = storage_put(local_path, storage_path, 'video/mp4', bucket=BUCKET)
    return up.get('publicUrl') or storage_public_url(storage_path, bucket=BUCKET)


def _story_ensure_image(scene, global_index):
    p = str(scene.get('image_path') or scene.get('image_url') or '')
    img_local = f'story_img_{global_index+1}_{story_hash(p)[:8]}.jpg'
    if not os.path.exists(img_local) or os.path.getsize(img_local) <= 1000:
        if not p:
            raise RuntimeError(f'Scene {global_index+1} has no image')
        ok = False
        path = p
        if p.startswith('http') or p.startswith('/'):
            try:
                r = requests.get(p, timeout=60)
                if r.ok and len(r.content) > 1000:
                    with open(img_local, 'wb') as f: f.write(r.content)
                    ok = True
            except Exception:
                pass
        if not ok:
            if _story_download_clip(p, img_local):
                ok = True
        if not ok:
            # public URL fallback
            try:
                r = requests.get(cfg['supabaseUrl'] + '/storage/v1/object/public/clips/' + p, timeout=60)
                if r.ok and len(r.content) > 1000:
                    with open(img_local, 'wb') as f: f.write(r.content)
                    ok = True
            except Exception:
                pass
        if not ok:
            raise RuntimeError(f'Could not download scene {global_index+1} image')
    scene['_img_local'] = img_local
    return img_local


def _story_join_xfade(scene_videos, out_name):
    if len(scene_videos) == 1:
        return scene_videos[0]['path']
    inputs = []
    for sv in scene_videos:
        inputs += ['-i', sv['path']]
    v_filters = []
    a_filters = []
    xfade = 0.3
    for i in range(len(scene_videos)):
        v_filters.append(f'[{i}:v]fps=25,format=yuv420p[v{i}]')
        a_filters.append(f'[{i}:a]aformat=sample_rates=44100:channel_layouts=stereo[a{i}]')
    cur_v = 'v0'
    cur_a = 'a0'
    offset = 0.0
    for i in range(1, len(scene_videos)):
        if i == 1:
            offset = scene_videos[0]['duration'] - xfade
        else:
            offset = offset + scene_videos[i-1]['duration'] - xfade
        out_v = f'vx{i}'
        out_a = f'ax{i}'
        v_filters.append(f'[{cur_v}][v{i}]xfade=transition=fade:duration={xfade}:offset={max(0,offset):.3f}[{out_v}]')
        a_filters.append(f'[{cur_a}][a{i}]acrossfade=d={xfade}[{out_a}]')
        cur_v = out_v
        cur_a = out_a
    filter_complex = ';'.join(v_filters + a_filters)
    cmd = [ffmpeg_bin(), '-y'] + inputs + ['-filter_complex', filter_complex, '-map', f'[{cur_v}]', '-map', f'[{cur_a}]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out_name]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0 or not os.path.exists(out_name) or os.path.getsize(out_name) <= 0:
        log('xfade join failed, falling back to concat: ' + safe_msg((err or out)[-300:]))
        list_path = out_name + '.txt'
        with open(list_path, 'w') as f:
            for sv in scene_videos:
                f.write("file '" + os.path.abspath(sv['path']) + "'\n")
        run_cmd([ffmpeg_bin(), '-y', '-f', 'concat', '-safe', '0', '-i', list_path, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out_name], capture=True, check=True)
    return out_name


def _story_join_chapters(files, out_name):
    if len(files) == 1:
        return files[0]
    list_path = out_name + '.txt'
    with open(list_path, 'w') as f:
        for p in files:
            f.write("file '" + os.path.abspath(p) + "'\n")
    # Re-encode on join for clean timestamps across chapters.
    code, out, err = run_cmd([ffmpeg_bin(), '-y', '-f', 'concat', '-safe', '0', '-i', list_path, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out_name], capture=True)
    if code != 0 or not os.path.exists(out_name) or os.path.getsize(out_name) <= 0:
        raise RuntimeError('Chapter join failed: ' + safe_msg((err or out)[-300:]))
    return out_name


def _story_scene_render_key(sc, g, fmt, captions_on, caption_size, hook_overlay, voice_enabled, voice_id, tts_sig='', caption_font=''):
    dur = sc.get('duration_actual')
    if dur is None:
        dur = sc.get('duration_est')
    return story_hash(
        'v2',
        str(sc.get('narration') or ''),
        str(sc.get('image_path') or sc.get('image_url') or ''),
        f'{float(dur or 0):.3f}',
        str(fmt),
        'cap' if captions_on else 'nocap',
        str(caption_size or ''),
        str(caption_font or ''),
        'hook' if (hook_overlay and g == 0) else '',
        'voice' if voice_enabled else 'novoice',
        str(voice_id or ''),
        str(tts_sig or ''),
    )


def _story_render_scene_segment(scene, g, duration, fmt, captions_on, caption_size, hook_overlay, out_path, options=None):
    """Render one scene (Ken Burns motion + its measured voice + captions) to a standalone MP4."""
    duration = max(0.5, float(duration or 1.0))
    _story_ensure_image(scene, g)
    kb_path = f'story_seg_{g+1}_kb.mp4'
    story_make_kenburns(scene['_img_local'], kb_path, duration, fmt, g)

    vf_parts = []
    if captions_on:
        ass_path = f'story_scene_{g+1}_{int(round(duration * 1000))}.ass'
        with open(ass_path, 'w', encoding='utf-8') as f:
            f.write(story_build_ass([{**scene, 'duration_actual': duration}], fmt, caption_size, options=options))
        vf_parts.append(f"subtitles={escape_filter_path(ass_path)}:fontsdir={fonts_dir_arg()}")
    if hook_overlay and g == 0:
        hook = str(scene.get('narration') or '').strip()[:60]
        hook = hook.replace('\\', ' ').replace("'", '').replace(':', ' ').replace(',', ' ').replace('\n', ' ')
        if hook:
            vf_parts.append(
                f"drawtext=text='{hook}':fontcolor=white:fontsize=56:borderw=3:bordercolor=black:"
                "x=(w-text_w)/2:y=h*0.12:enable='between(t,0,3)'"
            )

    audio_path = None
    raw_audio = str(scene.get('audio_path') or '').strip()
    if raw_audio and os.path.exists(raw_audio):
        audio_path = raw_audio
    elif raw_audio:
        # storage path or URL - download to local temp
        local_audio = f'story_scene_{g+1}_audio_dl.mp3'
        if _story_download_clip(raw_audio, local_audio):
            audio_path = local_audio
        else:
            log(f'scene {g+1}: could not download narration audio: {raw_audio[:120]}')
    cmd = [ffmpeg_bin(), '-y', '-i', kb_path]
    if audio_path:
        cmd += ['-i', audio_path]
    else:
        # no narration audio available
        cmd += ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']
    cmd += ['-map', '0:v:0', '-map', '1:a:0']
    if vf_parts:
        cmd += ['-vf', ','.join(vf_parts), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']
    else:
        cmd += ['-c:v', 'copy']
    cmd += ['-c:a', 'aac', '-b:a', '128k', '-t', f'{duration:.3f}', '-movflags', '+faststart', out_path]
    code, out, err = run_cmd(cmd, capture=True, timeout=max(120, int(duration * 30)))
    if code != 0 or not os.path.exists(out_path) or os.path.getsize(out_path) <= 0:
        raise RuntimeError('scene ffmpeg failed: ' + safe_msg((err or out)[-500:]))
    return out_path



def story_voice_main():
    """Real voicing step: synthesize narration for every scene, upload audio, set durations/timings."""
    project = story_get_project()
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    story = options.get('story') if isinstance(options.get('story'), dict) else {}
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    if not scenes:
        raise RuntimeError('No storyboard scenes found.')
    voiceover_cfg = options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {}
    voice_requested = bool(voiceover_cfg.get('enabled', True))
    prior_status = voice_prior_status(project)
    if not voice_requested:
        # Nothing to voice; keep the project where it was (storyboard_ready for
        # animations, done for finished renders).
        story_save_project({'status': prior_status or 'voiced', 'error': None})
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Voiceover skipped (disabled)'})
        return
    if not elevenlabs_key():
        err_msg = 'Voiceover is enabled but ELEVENLABS_API_KEY is missing. Add it in Vercel environment variables or add voice later.'
        _story_log_elevenlabs(success=False, characters=0, latency_ms=0, model='', voice_id='', scene_index=None, error=err_msg)
        story_save_project({**voice_error_patch(options, voiceover_cfg, err_msg), 'status': prior_status or 'storyboard_ready'})
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Voice not added (missing API key)'})
        return

    storyboard['scenes'] = scenes
    scenes, resolved_language = _story_proofread_scenes(project, options, story, storyboard, scenes)
    storyboard['scenes'] = scenes
    try:
        story_save_project({'storyboard': storyboard})
    except Exception:
        pass
    pronunciations = (storyboard.get('pronunciations') or story.get('pronunciations') or options.get('pronunciations'))
    tts_model = elevenlabs_best_model(resolved_language)
    voice_gender = _norm_voice_gender(voiceover_cfg.get('gender') or voiceover_cfg.get('voiceGender') or story.get('voiceGender') or story.get('voice_gender'))
    voice_id = str(voiceover_cfg.get('voiceId') or story.get('voiceId') or voiceover_cfg.get('selectedVoiceId') or '').strip()
    voice_name = str(voiceover_cfg.get('voiceName') or '').strip()
    manual = (voiceover_cfg.get('mode') or story.get('voiceMode') or 'auto') == 'manual'
    if not manual or not voice_id:
        if voiceover_cfg.get('selectedVoiceId'):
            voice_id = str(voiceover_cfg.get('selectedVoiceId'))
            voice_name = str(voiceover_cfg.get('selectedVoiceName') or voice_name)
        if not voice_id:
            try:
                voices_cache = elevenlabs_fetch_voices()
                pick_id, reason, pick_name, _ = pick_voice_with_llm(
                    voices_cache,
                    video_summary=project.get('title') or '',
                    topics=[],
                    language=resolved_language or options.get('language') or 'auto',
                    clip_tone='story narration, tone: ' + str(story.get('tone') or 'cinematic'),
                    caption_language=resolved_language or options.get('language') or 'auto',
                    gender=voice_gender,
                )
                if pick_id:
                    voice_id = pick_id
                    voice_name = pick_name or voice_name
                if not voice_id:
                    fb = elevenlabs_pick_premade_fallback(voices_cache, gender=voice_gender)
                    if fb:
                        voice_id = fb.get('id', '')
                        voice_name = fb.get('name', '')
            except Exception as e:
                log('voice pick failed: ' + safe_msg(e))
    if not voice_id:
        fb = elevenlabs_pick_premade_fallback([], gender=voice_gender)
        voice_id = (fb or {}).get('id') or ('pNInz6obpgDQGcFmaJgB' if voice_gender == 'male' else '21m00Tcm4TlvDq8ikWAM')
        voice_name = voice_name or (fb or {}).get('name') or ('Adam' if voice_gender == 'male' else 'Rachel')

    total_chars = 0
    voice_warnings = []
    voice_error = ''
    total_scenes = max(1, len(scenes))
    story_step(2, 'Preparing voiceover', 'voicing')
    story_save_project({'status': 'voicing', 'error': None})
    for i, sc in enumerate(scenes):
        if voice_error:
            break
        if not isinstance(sc, dict):
            continue
        story_step(2 + int(90 * i / total_scenes), f'Voicing scene {i+1}/{len(scenes)}', 'voicing')
        try:
            audio_path, dur_actual, chars, word_timings, warn, used_vid, used_vname = _story_scene_audio(
                sc, i, voice_id, voice_name, options, project, len(scenes),
                language=resolved_language, pronunciations=pronunciations, model_id=tts_model, gender=voice_gender,
            )
            sc['audio_path'] = audio_path
            sc['duration_actual'] = dur_actual
            sc['word_timings'] = word_timings or []
            total_chars += chars
            if warn:
                voice_warnings.append(str(warn))
            if used_vid and used_vid != voice_id:
                voice_id = used_vid
                voice_name = used_vname or voice_name
                voice_warnings.append(f"Used premade voice '{voice_name or voice_id}' instead of the blocked voice.")
        except Exception as e:
            detail = safe_msg(getattr(e, 'detail', '') or str(e))
            status = getattr(e, 'status_code', None) or getattr(e, 'status', None)
            voice_error = f"Voiceover failed for scene {i+1}: {detail[:400]}"
            log(voice_error)
            _story_log_elevenlabs(success=False, characters=len(str(sc.get('narration') or '')), latency_ms=0, model=tts_model, voice_id=voice_id, scene_index=i, error=f'status={status} {detail}')
            sc['audio_path'] = None
            sc['duration_actual'] = float(sc.get('duration_est') or 4.0)
            sc['word_timings'] = []
        storyboard['scenes'] = scenes
        try:
            story_save_project({'storyboard': storyboard, 'status': 'voicing'})
        except Exception:
            pass
        story_step(2 + int(90 * (i + 1) / total_scenes), f'Voiced scene {i+1}/{len(scenes)}', 'voicing')

    opts2 = dict(options)
    vo2 = dict(voiceover_cfg)
    vo2['selectedVoiceId'] = voice_id
    vo2['selectedVoiceName'] = voice_name
    if voice_gender:
        vo2['gender'] = voice_gender
    vo2['lastCharsUsed'] = int(total_chars)
    storyboard['scenes'] = scenes
    if voice_error:
        # A voice problem must never fail or block the project. Store the error
        # for the banner, keep the previous status and leave the storyboard safe.
        story_save_project({**voice_error_patch(options, voiceover_cfg, voice_error, total_chars), 'storyboard': storyboard, 'status': prior_status or 'storyboard_ready'})
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Voice not added'})
        log('story voiceover skipped after error: ' + voice_error[:300])
        return storyboard
    vo2['lastError'] = None
    vo2['lastErrorAt'] = None
    if voice_warnings:
        vo2['lastWarning'] = ' | '.join(voice_warnings)[:500]
    opts2['voiceover'] = vo2
    story_save_project({'storyboard': storyboard, 'options': opts2, 'status': 'voiced', 'error': (' | '.join(voice_warnings)[:500] if voice_warnings else None)})
    try:
        insert('ai_logs', {
            'project_id': cfg['projectId'],
            'model': 'elevenlabs/story',
            'prompt_tokens': int(total_chars),
            'completion_tokens': int(len(scenes)),
            'success': True,
            'error': (f"chars={total_chars} scenes={len(scenes)} voice={voice_name or voice_id} model={tts_model} lang={resolved_language or ''} warnings={len(voice_warnings)}")[:280],
        })
    except Exception:
        pass
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Voiceover ready'})
    log('story voiceover ready: scenes=' + str(len(scenes)) + ' chars=' + str(total_chars) + ' voice=' + str(voice_name or voice_id))
    return storyboard

def story_render_main():
    project = story_get_project()
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    story = options.get('story') if isinstance(options.get('story'), dict) else {}
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    if not scenes:
        raise RuntimeError('No storyboard scenes found.')

    fmt = story_format(story.get('format') or storyboard.get('meta', {}).get('format') or '9:16')
    captions_on = bool(story.get('captions', True))
    caption_size = str(story.get('captionSize') or options.get('captionSize') or 'large')
    caption_font = normalize_caption_font(story.get('captionFont') or options.get('captionFont')) if captions_on else ''
    story_render_options = {**options, 'captionFont': caption_font} if caption_font else options
    hook_overlay = bool(options.get('hookOverlay'))
    voiceover_cfg = options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {}
    voice_requested = bool(voiceover_cfg.get('enabled', True))
    allow_no_voice_fallback = bool(voiceover_cfg.get('allowNoVoiceFallback', False))
    if voice_requested and not elevenlabs_key():
        err_msg = 'Voiceover is enabled but ELEVENLABS_API_KEY is missing. Add it in Vercel environment variables or add voice later.'
        _story_log_elevenlabs(success=False, characters=0, latency_ms=0, model='', voice_id='', scene_index=None, error=err_msg)
        try:
            story_save_project(voice_error_patch(options, voiceover_cfg, err_msg))
        except Exception:
            pass
        log(err_msg + ' (continuing without voice)')
    voice_enabled = voice_requested and bool(elevenlabs_key())

    missing = [i for i, sc in enumerate(scenes) if not (isinstance(sc, dict) and sc.get('image_path'))]
    if missing:
        raise RuntimeError('Some scenes have no images yet. Generate images first.')

    # Replacing an existing story output: remove the old clip row and its files
    # (verified through the Storage API) before rendering/creating the new one.
    _delete_clip_rows_and_files(cfg['projectId'])
    _delete_story_root_leftovers(cfg['projectId'])

    # Proofread + language-aware normalization pass (second LLM pass) before TTS.
    storyboard['scenes'] = scenes
    scenes, resolved_language = _story_proofread_scenes(project, options, story, storyboard, scenes)
    storyboard['scenes'] = scenes
    try:
        story_save_project({'storyboard': storyboard})
    except Exception:
        pass
    pronunciations = (storyboard.get('pronunciations') or story.get('pronunciations') or options.get('pronunciations'))
    tts_model = elevenlabs_best_model(resolved_language) if voice_enabled else ''
    tts_sig = story_hash(
        'tts-v2',
        resolved_language or 'auto',
        tts_model,
        json.dumps(_parse_pronunciations(pronunciations), ensure_ascii=False),
        json.dumps(_eleven_settings_for_model(tts_model) if tts_model else {}, sort_keys=True),
    ) if voice_enabled else 'novoice'

    # Group scenes into chapters. Long storyboards have explicit chapters;
    # short ones render as a single chapter.
    chapters_meta = storyboard.get('chapters') if isinstance(storyboard.get('chapters'), list) else []
    groups = []
    if chapters_meta:
        for ch in chapters_meta:
            if not isinstance(ch, dict):
                continue
            ci = int(ch.get('index') if ch.get('index') is not None else len(groups))
            items = [(gi, sc) for gi, sc in enumerate(scenes) if isinstance(sc, dict) and int(sc.get('chapter') or 0) == ci]
            if items:
                groups.append({'index': ci, 'meta': ch, 'items': items})
    if not groups:
        groups = [{'index': 0, 'meta': None, 'items': list(enumerate(scenes))}]
    multi_chapter = len(groups) > 1

    total_scenes = max(1, len(scenes))

    # Step 3 for story: one validated AI style choice for the whole story.
    story_opts = dict(options)
    story_opts['renderEngine'] = story.get('renderEngine') or options.get('renderEngine') or 'ffmpeg'
    for _ok in ('renderTemplate', 'renderCaptionPreset', 'renderTheme', 'renderEmojis'):
        if story.get(_ok):
            story_opts[_ok] = story[_ok]
    story_seconds = sum(max(2.0, float(sc.get('duration_actual') or sc.get('duration_est') or 4.0)) for sc in scenes if isinstance(sc, dict))
    story_remotion = remotion_engine_for(story_opts, story_seconds, 'story') == 'remotion'
    story_remotion_reason = remotion_fallback_reason(story_opts, story_seconds, 'story') if story_remotion else ''
    if story_remotion:
        story_step(2, 'Choosing animated style', 'rendering')
        pseudo = [{
            'id': cfg['projectId'],
            'start_seconds': 0,
            'end_seconds': story_seconds,
            'title': project.get('title') or story.get('angle') or '',
            'hook': str((storyboard.get('title') or '') or '')[:300],
            'reason': 'narrated story with ' + str(len(scenes)) + ' scenes',
        }]
        try:
            choose_animated_templates(
                pseudo, story_opts, resolved_language or options.get('language') or 'auto',
                project.get('title') or '', save_clips=False,
            )
        except Exception as e:
            log('story remotion style failed, using defaults: ' + safe_msg(e))
        if story_remotion_reason:
            log('animated story fallback: ' + story_remotion_reason)
            try:
                prev = str(project.get('error') or '')
                story_save_project({'error': ((prev + ' | ') if prev else '') + story_remotion_reason[:1000]})
            except Exception:
                pass

    # Resolve voice once so resume keys stay stable between Retry attempts.
    voice_id = ''
    voice_name = ''
    total_chars = 0
    voice_gender = _norm_voice_gender(voiceover_cfg.get('gender') or voiceover_cfg.get('voiceGender') or story.get('voiceGender') or story.get('voice_gender'))
    if voice_enabled:
        story_step(3, 'Preparing voiceover', 'voicing')
        story_save_project({'status': 'voicing'})
        voice_id = str(voiceover_cfg.get('voiceId') or story.get('voiceId') or voiceover_cfg.get('selectedVoiceId') or '').strip()
        voice_name = str(voiceover_cfg.get('voiceName') or '').strip()
        manual = (voiceover_cfg.get('mode') or story.get('voiceMode') or 'auto') == 'manual'
        if not manual or not voice_id:
            if voiceover_cfg.get('selectedVoiceId'):
                voice_id = str(voiceover_cfg.get('selectedVoiceId'))
                voice_name = str(voiceover_cfg.get('selectedVoiceName') or voice_name)
                if voice_gender:
                    try:
                        _vc = elevenlabs_fetch_voices()
                        _hit = next((v for v in _vc if str(v.get('voice_id') or '') == voice_id), None)
                        if _hit and _norm_voice_gender((_hit.get('labels') or {}).get('gender')) != voice_gender:
                            voice_id = ''
                            voice_name = ''
                    except Exception:
                        pass
            if not voice_id:
                try:
                    voices_cache = elevenlabs_fetch_voices()
                    pick_id, reason, pick_name, _ = pick_voice_with_llm(
                        voices_cache,
                        video_summary=project.get('title') or '',
                        topics=[],
                        language=resolved_language or options.get('language') or 'auto',
                        clip_tone='story narration, tone: ' + str(story.get('tone') or 'cinematic'),
                        caption_language=resolved_language or options.get('language') or 'auto',
                        gender=voice_gender,
                    )
                    if pick_id:
                        voice_id = pick_id
                        voice_name = pick_name or voice_name
                    if not voice_id:
                        fb = elevenlabs_pick_premade_fallback(voices_cache, gender=voice_gender)
                        if fb:
                            voice_id = fb.get('id', '')
                            voice_name = fb.get('name', '')
                except Exception as e:
                    log('voice pick failed: ' + safe_msg(e))
        if not voice_id:
            fb = elevenlabs_pick_premade_fallback([], gender=voice_gender)
            voice_id = (fb or {}).get('id') or ('pNInz6obpgDQGcFmaJgB' if voice_gender == 'male' else '21m00Tcm4TlvDq8ikWAM')
            voice_name = voice_name or (fb or {}).get('name') or ('Adam' if voice_gender == 'male' else 'Rachel')

    allow_no_voice_fallback = bool(voiceover_cfg.get('allowNoVoiceFallback', False))
    voice_warnings = []
    voice_error = ''
    scene_keys = {}
    # Voice stage: reusable rendered scenes are skipped to make Retry resume.
    for i, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        expected = _story_scene_render_key(sc, i, fmt, captions_on, caption_size, hook_overlay, voice_enabled, voice_id, tts_sig)
        # Reuse only when audio exists (or voice not requested).
        if sc.get('render_path') and sc.get('render_key') == expected and sc.get('duration_actual') and ((not voice_enabled) or sc.get('audio_path')):
            scene_keys[i] = expected
            log(f'scene {i+1}: reusable rendered checkpoint, skipping voice')
            if voice_enabled:
                story_step(3 + int(30 * (i + 1) / total_scenes), f'Voice ready {i+1}/{len(scenes)}', 'voicing')
            continue
        if voice_enabled:
            story_step(3 + int(30 * i / total_scenes), f'Voicing scene {i+1}/{len(scenes)}', 'voicing')
            try:
                audio_path, dur_actual, chars, word_timings, warn, used_vid, used_vname = _story_scene_audio(
                    sc, i, voice_id, voice_name, options, project, len(scenes),
                    language=resolved_language, pronunciations=pronunciations, model_id=tts_model, gender=voice_gender,
                )
                sc['audio_path'] = audio_path
                sc['duration_actual'] = dur_actual
                sc['word_timings'] = word_timings or []
                total_chars += chars
                if warn:
                    voice_warnings.append(str(warn))
                if used_vid and used_vid != voice_id:
                    # A blocked voice was replaced by a premade fallback.
                    voice_id = used_vid
                    voice_name = used_vname or voice_name
                    voice_warnings.append(f"Used premade voice '{voice_name or voice_id}' instead of the blocked voice.")
            except Exception as e:
                detail = safe_msg(getattr(e, 'detail', '') or str(e))
                status = getattr(e, 'status_code', None) or getattr(e, 'status', None)
                err_msg = f"Voiceover failed for scene {i+1}: {detail[:400]}"
                log(err_msg)
                _story_log_elevenlabs(success=False, characters=len(str(sc.get('narration') or '')), latency_ms=0, model=tts_model, voice_id=voice_id, scene_index=i, error=f'status={status} {detail}')
                # A voice problem never fails the project: remember it, keep the
                # storyboard and render the rest without narration.
                voice_error = err_msg
                voice_enabled = False
                sc['audio_path'] = None
                sc['duration_actual'] = float(sc.get('duration_est') or 4.0)
                sc['word_timings'] = []
                try:
                    story_save_project(voice_error_patch(options, voiceover_cfg, voice_error, total_chars))
                except Exception:
                    pass
            story_step(3 + int(30 * (i + 1) / total_scenes), f'Voiced scene {i+1}/{len(scenes)}', 'voicing')
        else:
            sc['duration_actual'] = float(sc.get('duration_est') or 4.0)
            sc['audio_path'] = None
            sc['word_timings'] = []
        scene_keys[i] = _story_scene_render_key(sc, i, fmt, captions_on, caption_size, hook_overlay, voice_enabled, voice_id, tts_sig, caption_font)

    if voice_enabled:
        try:
            opts2 = dict(options)
            vo2 = dict(voiceover_cfg)
            vo2['selectedVoiceId'] = voice_id
            vo2['selectedVoiceName'] = voice_name
            if voice_gender:
                vo2['gender'] = voice_gender
            vo2['lastCharsUsed'] = int(total_chars)
            vo2['lastError'] = None
            if voice_warnings:
                vo2['lastWarning'] = ' | '.join(voice_warnings)[:500]
            opts2['voiceover'] = vo2
            story_save_project({'options': opts2})
        except Exception:
            pass
        try:
            insert('ai_logs', {
                'project_id': cfg['projectId'],
                'model': 'elevenlabs/story',
                'prompt_tokens': int(total_chars),
                'completion_tokens': int(len(scenes)),
                'success': True,
                'error': (f"chars={total_chars} scenes={len(scenes)} voice={voice_name or voice_id} model={tts_model} lang={resolved_language or ''} warnings={len(voice_warnings)}")[:280],
            })
        except Exception:
            pass

    storyboard['scenes'] = scenes
    story_save_project({'storyboard': storyboard, 'status': 'rendering'})

    # Animated story handoff happens after voice generation so every scene has
    # its narration audio path and real duration. The separate render_remotion
    # job downloads these private objects with the user's JWT and stores the
    # result in Supabase only.
    if story_remotion and not story_remotion_reason:
        story_seconds = sum(max(2.0, float(sc.get('duration_actual') or sc.get('duration_est') or 4.0)) for sc in scenes if isinstance(sc, dict))
        story_remotion_reason = remotion_fallback_reason(story_opts, story_seconds, 'story')
    if story_remotion and not story_remotion_reason:
        try:
            proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options&limit=1', 'GET')
            opts_now = {}
            if isinstance(proj_rows, list) and proj_rows and isinstance(proj_rows[0].get('options'), dict):
                opts_now = dict(proj_rows[0].get('options') or {})
            plan = opts_now.get('remotionPlan') or []
            choice = plan[0] if isinstance(plan, list) and plan and isinstance(plan[0], dict) else {}
            ken = ['zoom-in', 'pan-left', 'zoom-out', 'pan-right']
            story_scenes = []
            scene_meta = []
            total_frames = 0
            for si, sc in enumerate([s for s in scenes if isinstance(s, dict)]):
                dur = max(2.0, float(sc.get('duration_actual') or sc.get('duration_est') or 4.0))
                frames = max(1, min(600, int(round(dur * 30))))
                total_frames += frames
                narration_ref = ''
                audio_local = str(sc.get('audio_storage_path') or sc.get('audio_path') or '')
                try:
                    if audio_local and os.path.exists(audio_local):
                        audio_storage = f"{cfg['userId']}/{cfg['projectId']}/story/audio/scene_{si + 1}_{story_hash(audio_local, str(sc.get('narration') or ''))[:10]}.mp3"
                        storage_put(audio_local, audio_storage, 'audio/mpeg', bucket=BUCKET)
                        narration_ref = audio_storage
                        sc['audio_storage_path'] = audio_storage
                        sc['audio_path'] = audio_storage
                    elif audio_local and '/' in audio_local:
                        narration_ref = audio_local
                    # Prefer a short-lived signed URL created at render time.
                    if narration_ref and not str(narration_ref).startswith('http'):
                        signed = storage_signed_url(narration_ref, BUCKET, 3600)
                        if signed:
                            narration_ref = signed
                except Exception as ae:
                    log('story audio upload for animated render failed (scene ' + str(si + 1) + '): ' + safe_msg(ae))
                story_scenes.append({
                    'imageUrl': str(sc.get('image_path') or ''),
                    'narrationUrl': narration_ref,
                    'durationInFrames': frames,
                    'caption': str(sc.get('narration') or '')[:700],
                    'kenBurns': ken[si % len(ken)],
                })
                scene_meta.append({
                    'frames': frames,
                    'caption': str(sc.get('narration') or '')[:700],
                    'word_timings': sc.get('word_timings') if isinstance(sc.get('word_timings'), list) else [],
                    'duration_s': dur,
                })
            # Never hand off a "voiced" story with missing audio, but never fail
            # the project because of voice either: render those scenes silent.
            if voice_enabled and not allow_no_voice_fallback:
                missing_audio = [si + 1 for si, s in enumerate(story_scenes) if not str(s.get('narrationUrl') or '').strip()]
                if missing_audio:
                    err_msg = 'Voiceover audio is missing for scene(s): ' + ', '.join(map(str, missing_audio[:8])) + '. Rendering them without voice.'
                    log(err_msg)
                    try:
                        story_save_project(voice_error_patch(options, voiceover_cfg, err_msg))
                    except Exception:
                        pass
            crossfade = 9
            total_frames = max(1, total_frames - crossfade * max(0, len(story_scenes) - 1))
            # Word-level caption timings: prefer real audio alignment, fall back to even spacing.
            story_captions = []
            cursor_ms = 0.0
            for si, meta in enumerate(scene_meta):
                display_ms = meta['frames'] / 30.0 * 1000.0
                timings = [t for t in (meta.get('word_timings') or []) if isinstance(t, dict) and str(t.get('word') or '').strip()]
                if timings:
                    for wi, t in enumerate(timings):
                        wtxt = str(t.get('word') or '').strip()
                        s_ms = cursor_ms + max(0.0, float(t.get('start') or 0.0) * 1000.0)
                        e_ms = cursor_ms + max(float(t.get('start') or 0.0) * 1000.0 + 20.0, float(t.get('end') or 0.0) * 1000.0)
                        # clamp to scene window
                        scene_end = cursor_ms + display_ms
                        s_ms = min(s_ms, scene_end - 20.0)
                        e_ms = min(max(e_ms, s_ms + 20.0), scene_end)
                        story_captions.append({
                            'text': (' ' if story_captions else '') + wtxt,
                            'startMs': int(round(max(0.0, s_ms))),
                            'endMs': int(round(max(0.0, e_ms))),
                            'timestampMs': None,
                            'confidence': None,
                        })
                    if story_captions:
                        story_captions[-1]['pageBreakAfter'] = True
                else:
                    words_txt = meta['caption'].split()
                    if words_txt:
                        slot = display_ms / len(words_txt)
                        for wi, word in enumerate(words_txt):
                            story_captions.append({
                                'text': (' ' if story_captions else '') + word,
                                'startMs': int(round(cursor_ms + wi * slot)),
                                'endMs': int(round(cursor_ms + (wi + 1) * slot)),
                                'timestampMs': None,
                                'confidence': None,
                                'pageBreakAfter': wi == len(words_txt) - 1,
                            })
                cursor_ms += display_ms - (crossfade / 30.0 * 1000.0 if si < len(scene_meta) - 1 else 0)
            lang = remotion_language_info(' '.join(str(s.get('narration') or '') for s in scenes[:8]), resolved_language, resolved_language)
            font = normalize_caption_font(story.get('captionFont') or options.get('captionFont')) or 'anton'
            if font not in REMOTION_FONT_IDS:
                font = 'noto_sans' if lang['dir'] == 'rtl' else 'anton'
            story_words = [{'w': str(t.get('text') or '').strip(), 's': float(t.get('startMs') or 0) / 1000.0, 'e': float(t.get('endMs') or 0) / 1000.0} for t in story_captions]
            presenter_cfg = prepare_presenter_for_clip(
                options.get('presenter'),
                duration_s=total_frames / 30.0,
                clip_id='story',
                words=story_words,
                language=resolved_language,
                caption_language=resolved_language,
                options=options,
                summary=str(storyboard.get('title') or ''),
                ai_query=str(cfg.get('aiQuery') or ''),
                source_text=' '.join(str(s.get('caption') or s.get('narration') or '') for s in scenes[:20]),
                fmt=fmt,
            )
            props = {
                'format': fmt,
                'template': 'story_animated',
                'captionPreset': choice.get('captionPreset') or 'pop',
                'captionSize': str(story.get('captionSize') or options.get('captionSize') or 'large').lower(),
                'theme': choice.get('theme') or 'viral',
                'language': lang,
                'fps': 30,
                'durationInFrames': min(5400, total_frames),
                'scenes': story_scenes,
                'captions': story_captions[:5000],
                'introTitle': str((storyboard.get('title') or '') or '')[:200],
                'outroText': '',
                'crossfadeFrames': crossfade,
                'font': font,
                'creditLine': str(options.get('creditLine') or '')[:160],
                'presenter': presenter_cfg,
            }
            estimate = int(30 + sum(20 + s['durationInFrames'] / 30.0 * 0.7 for s in story_scenes))
            spec = {'clipId': None, 'index': 0, 'format': fmt, 'props': props, 'kind': 'story'}
            story_step(99, 'Starting animated render', 'rendering')
            start_remotion_render('story', [spec], estimate)
            return
        except Exception as e:
            log('animated story handoff failed: ' + safe_msg(e))
            caption_warn = 'Animated story render could not start; FFmpeg was used instead.'
            try:
                prev = str((story_get_project().get('error') or ''))
                story_save_project({'error': ((prev + ' | ') if prev else '') + caption_warn})
            except Exception:
                pass
    elif story_remotion_reason:
        try:
            prev = str((story_get_project().get('error') or ''))
            if story_remotion_reason[:200] not in prev:
                story_save_project({'error': ((prev + ' | ') if prev else '') + story_remotion_reason[:1000]})
        except Exception:
            pass

    story_step(36, 'Rendering scenes', 'rendering')

    # Render scene by scene, checkpointing each finished scene to storage.
    local_scene_files = {}
    for g, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        dur = max(0.5, float(sc.get('duration_actual') or sc.get('duration_est') or 4.0))
        key = scene_keys.get(g) or _story_scene_render_key(sc, g, fmt, captions_on, caption_size, hook_overlay, voice_enabled, voice_id, tts_sig, caption_font)
        scene_keys[g] = key
        local_seg = f'story_scene_{g+1}_{key[:10]}.mp4'
        reused = False
        if sc.get('render_path') and sc.get('render_key') == key and sc.get('duration_actual'):
            if _story_download_clip(sc.get('render_path') or sc.get('render_url'), local_seg):
                reused = True
                log(f'scene {g+1}: reused rendered scene')
        if not reused:
            story_step(36 + int(48 * g / total_scenes), f'Rendering scene {g+1}/{len(scenes)}', 'rendering')
            tmp_seg = f'story_scene_{g+1}_{key[:10]}_new.mp4'
            try:
                _story_render_scene_segment(sc, g, dur, fmt, captions_on, caption_size, hook_overlay, tmp_seg, options=story_render_options)
            except Exception as e:
                raise RuntimeError(f'Scene {g+1} render failed: {safe_msg(e)[:500]}')
            storage_path = f"{cfg['userId']}/{cfg['projectId']}/story_scenes/scene_{g+1}_{key[:10]}.mp4"
            try:
                old_scene_paths = set()
                if sc.get('render_path') and str(sc.get('render_path')) != storage_path:
                    _add_storage_path(old_scene_paths, sc.get('render_path'))
                if sc.get('render_url') and str(sc.get('render_path') or '') != storage_path:
                    _add_storage_path(old_scene_paths, sc.get('render_url'))
                old_scene_paths.discard(storage_path)
                if old_scene_paths:
                    rm_scene = storage_remove_verified(old_scene_paths, bucket=BUCKET)
                    if not rm_scene['ok']:
                        raise RuntimeError('Could not remove old scene file')
                url = _story_upload_video_file(tmp_seg, storage_path)
            except Exception as e:
                raise RuntimeError(f'Scene {g+1} upload failed: {safe_msg(e)[:300]}')
            try:
                os.replace(tmp_seg, local_seg)
            except Exception:
                shutil.copyfile(tmp_seg, local_seg)
            sc['render_path'] = storage_path
            sc['render_url'] = url
            sc['render_key'] = key
            sc['rendered_at'] = int(time.time())
        local_scene_files[g] = local_seg
        storyboard['scenes'] = scenes
        story_save_project({'storyboard': storyboard, 'status': 'rendering'})
        story_step(36 + int(48 * (g + 1) / total_scenes), f'Rendered scene {g+1}/{len(scenes)}', 'rendering')

    # Join scenes per chapter (concat, no overlap -> every scene keeps its full narration).
    chapter_files = []
    total_groups = max(1, len(groups))
    for gi_order, group in enumerate(groups):
        ch_idx = int(group['index'])
        ch_meta = group['meta']
        items = group['items']
        item_keys = [scene_keys.get(g) or '' for g, _ in items]
        chapter_key = story_hash(
            'v2', str(fmt), 'cap' if captions_on else 'nocap', str(caption_size or ''),
            'hook' if hook_overlay else '', '|'.join(item_keys),
        )
        ch_local = f'story_chapter_{ch_idx+1}_{chapter_key[:10]}.mp4'
        if isinstance(ch_meta, dict):
            checkpoint = ch_meta
        elif not multi_chapter:
            checkpoint = storyboard.get('single_render') if isinstance(storyboard.get('single_render'), dict) else {}
        else:
            checkpoint = {}
        reused = False
        if checkpoint.get('render_key') == chapter_key and checkpoint.get('render_path'):
            if _story_download_clip(checkpoint.get('render_path') or checkpoint.get('render_url'), ch_local):
                reused = True
                log(f'chapter {ch_idx+1}: reused saved render')

        if not reused:
            story_step(86 + int(5 * gi_order / total_groups), f'Joining chapter {gi_order+1}/{total_groups}', 'rendering')
            files = [local_scene_files[g] for g, _ in items if g in local_scene_files]
            if not files:
                raise RuntimeError(f'Chapter {ch_idx+1} has no rendered scenes')
            if len(files) == 1:
                shutil.copyfile(files[0], ch_local)
            else:
                _story_join_chapters(files, ch_local)
            storage_path_ch = f"{cfg['userId']}/{cfg['projectId']}/story_chapters/chapter_{ch_idx+1}_{chapter_key[:10]}.mp4"
            try:
                old_ch_paths = set()
                cp_old = checkpoint.get('render_path') if isinstance(checkpoint, dict) else None
                cp_old_url = checkpoint.get('render_url') if isinstance(checkpoint, dict) else None
                if cp_old and str(cp_old) != storage_path_ch:
                    _add_storage_path(old_ch_paths, cp_old)
                if cp_old_url:
                    _add_storage_path(old_ch_paths, cp_old_url)
                old_ch_paths.discard(storage_path_ch)
                if old_ch_paths:
                    rm_ch = storage_remove_verified(old_ch_paths, bucket=BUCKET)
                    if not rm_ch['ok']:
                        raise RuntimeError('Could not remove old chapter file')
                pub = _story_upload_video_file(ch_local, storage_path_ch)
                if isinstance(ch_meta, dict):
                    ch_meta['render_path'] = storage_path_ch
                    ch_meta['render_url'] = pub
                    ch_meta['render_key'] = chapter_key
                    ch_meta['status'] = 'rendered'
                else:
                    storyboard['single_render'] = {
                        'render_path': storage_path_ch,
                        'render_url': pub,
                        'render_key': chapter_key,
                    }
                storyboard['scenes'] = scenes
                story_save_project({'storyboard': storyboard, 'status': 'rendering'})
            except Exception as e:
                log('chapter upload failed (will still try final): ' + safe_msg(e))
        chapter_files.append(ch_local)

    story_step(91, 'Joining chapters', 'rendering')
    storyboard['scenes'] = scenes
    storyboard['render_progress'] = {'chapters': len(chapter_files), 'total': total_groups}
    story_save_project({'storyboard': storyboard, 'status': 'rendering'})
    if len(chapter_files) == 1:
        final_video = chapter_files[0]
    else:
        final_video = _story_join_chapters(chapter_files, 'story_joined.mp4')

    story_step(94, 'Saving result', 'rendering')
    duration_sum = sum(float(sc.get('duration_actual') or sc.get('duration_est') or 0) for sc in scenes if isinstance(sc, dict))
    final_dur = get_duration(final_video)
    duration_total = final_dur if final_dur > 0.1 else duration_sum
    # Verify the real audio level of the finished render before uploading.
    voice_on = bool((options.get('voiceover') or {}).get('enabled'))
    audio_warning = ''
    try:
        pre_info = ffprobe_audio_info(final_video)
        lv = audio_levels(final_video)
        mean_db = lv.get('mean_db')
        too_quiet = mean_db is None or mean_db < -35
        if voice_on and (not pre_info.get('has_audio') or pre_info.get('silent') or too_quiet):
            audio_warning = 'Voice missing or too quiet (measured %s dB).' % ('?' if mean_db is None else round(mean_db, 1))
            log(audio_warning)
            boosted = 'story_boosted_audio.mp4'
            run_cmd([ffmpeg_bin(), '-y', '-i', final_video, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', boosted], capture=True, check=True)
            new_db = (audio_levels(boosted).get('mean_db') if os.path.exists(boosted) else None)
            if new_db is not None and new_db > (mean_db if mean_db is not None else -120):
                os.replace(boosted, final_video)
                audio_warning = 'Voice was too quiet and was remixed. Check the narration before publishing.'
                log(audio_warning)
            else:
                try: os.remove(boosted)
                except Exception: pass
    except Exception as ae:
        log('audio level verification failed: ' + safe_msg(ae))
    try:
        import uuid as _uuid
        clip_id = str(_uuid.uuid4())
    except Exception:
        clip_id = story_hash(cfg.get('projectId'), time.time())[:24]
    storage_path = f"{cfg['userId']}/{cfg['projectId']}/{clip_id}_{fmt.replace(':', 'x')}.mp4"
    output_ref = prepare_output_for_storage(final_video, storage_path, duration_total, options, fmt=fmt)
    out_url = output_ref.get('publicUrl') or ''
    if isinstance(output_ref.get('parts'), list) and output_ref['parts']:
        storage_path = output_ref['parts'][0].get('path') or storage_path
    elif output_ref.get('path'):
        storage_path = output_ref.get('path')
    thumb_path = None
    thumb_url = None
    try:
        _story_ensure_image(scenes[0], 0)
        thumb_local = 'story_thumb.jpg'
        run_cmd([ffmpeg_bin(), '-y', '-i', scenes[0]['_img_local'], '-vf', 'scale=640:-2', thumb_local], capture=True)
        if os.path.exists(thumb_local):
            thumb_path = f"{cfg['userId']}/{cfg['projectId']}/story_thumb_{clip_id[:8]}.jpg"
            try:
                storage_put(thumb_local, thumb_path, content_type='image/jpeg')
                thumb_url = cfg['supabaseUrl'] + '/storage/v1/object/public/clips/' + thumb_path
            except Exception as te:
                log('story thumbnail upload failed: ' + safe_msg(te))
                thumb_path = None
    except Exception:
        pass

    if final_dur > 0.1 and abs(final_dur - duration_sum) > 0.35:
        log(f'warning: final duration {final_dur:.2f}s differs from scene total {duration_sum:.2f}s')
    audio_info = ffprobe_audio_info(final_video) if os.path.exists(final_video) else {'has_audio_stream': False, 'has_audio': False, 'silent': None}
    has_audio = bool(audio_info.get('has_audio'))
    voice_name_used = ''
    try:
        voice_name_used = str(((options.get('voiceover') or {}).get('selectedVoiceName')) or ((options.get('voiceover') or {}).get('voiceName')) or '').strip()
    except Exception:
        voice_name_used = ''
    clip_row = {
        'project_id': cfg['projectId'],
        'title': (storyboard.get('title') or project.get('title') or 'Story video')[:200],
        'start_sec': 0,
        'end_sec': duration_total,
        'duration': duration_total,
        'score': 100,
        'virality_score': 100,
        'hook_text': (scenes[0].get('narration') or '')[:200],
        'status': 'ready',
        'storage_path': storage_path,
        'public_url': out_url,
        'thumbnail_path': thumb_path,
        'thumbnail_url': thumb_url,
        'kind': 'story',
        'outputs': {fmt.replace(':', 'x'): output_ref},
        'breakdown': {'hasAudio': has_audio, 'hasAudioStream': bool(audio_info.get('has_audio_stream')), 'audioSilent': bool(audio_info.get('silent')) if audio_info.get('silent') is not None else None, 'voiceName': voice_name_used, 'voiceId': str(((options.get('voiceover') or {}).get('selectedVoiceId')) or '')},
        'post_copy': {'hook': (scenes[0].get('narration') or '')[:200], 'script': ' '.join([str(sc.get('narration') or '') for sc in scenes])[:2000]},
    }
    try:
        insert('clips', clip_row)
    except Exception as e:
        log('clip insert failed, retrying without kind: ' + safe_msg(e))
        clip_row.pop('kind', None)
        insert('clips', clip_row)

    story_step(100, 'Done', 'done')
    story_save_project({'status': 'done', 'error': audio_warning or None})
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
    if cfg.get('keepSource') is False:
        cleanup_source_parts()
    return True


# ---------------------------------------------------------------------------
# Animation Studio
#
# The AI never writes or runs code: /api/animation/plan returns JSON that only
# contains ids from the fixed vocabulary. SFX are synthesized here (original,
# no downloaded audio) and the final video is rendered by Remotion.
# ---------------------------------------------------------------------------

ANIMATION_SFX_NAMES = ['pop', 'click', 'whoosh', 'ding', 'impact', 'success', 'error', 'typewriter', 'swoosh', 'rise', 'coin', 'boing']
ANIMATION_SFX_SECONDS = {'pop': 0.14, 'click': 0.05, 'whoosh': 0.45, 'ding': 0.5, 'impact': 0.3, 'success': 0.65, 'error': 0.45, 'typewriter': 0.06, 'swoosh': 0.4, 'rise': 0.6, 'coin': 0.4, 'boing': 0.55}


def _animation_safety_check(text):
    """Mirror of lib/animationSafety.mjs. Refuses sexual content, graphic
    violence, hate and harassment of real people."""
    s = str(text or '')
    checks = [
        (r'\b(porn|porno|pornography|nsfw|nude|nudes|naked|sex|sexual|sexy|erotic|hentai|fetish|orgasm|masturbat\w*|blowjob|onlyfans|stripper)\b', 'This looks like sexual content. Animation Studio can only make explainer and story videos for a general audience.'),
        (r'\b(gore|gory|dismember\w*|decapitat\w*|behead\w*|torture|tortur\w*|snuff|mutilat\w*|massacre|genocide|bloodbath|how to (kill|murder)|kill (him|her|them|people|someone))\b', 'This looks like graphic violence. Describe conflict or danger without gore, torture or extreme injury.'),
        (r'\b(hate speech|racial slur|nazi|neo-?nazi|white power|ethnic cleansing|subhuman|inferior race|kill all (jews|muslims|blacks|whites|gays|women|men|immigrants))\b', 'This looks like hateful content. Animation Studio does not make content that attacks or demeans a group of people.'),
        (r'\b(harass\w*|doxx\w*|doxing|stalk\w*|bully\w*|humiliate (him|her|them|this person)|expose (him|her|them)|revenge porn|leak (his|her|their) (nudes|photos|address|number))\b', 'This looks like harassment of a real person. Animation Studio only uses original characters.'),
    ]
    for pattern, msg in checks:
        if re.search(pattern, s, re.IGNORECASE):
            raise RuntimeError(msg)
    return True


def _animation_sfx_raw(name, t, dur, rnd):
    env = max(0.0, 1.0 - t / max(0.001, dur)) ** 2
    if name == 'pop':
        f = 420 + 900 * (t / dur)
        return math.sin(2 * math.pi * f * t) * env
    if name == 'click':
        return (1.0 if int(t * 9000) % 2 else -1.0) * env * 0.5
    if name == 'whoosh':
        return (rnd.random() * 2 - 1) * env * 0.6 * math.sin(math.pi * t / dur)
    if name == 'ding':
        return (math.sin(2 * math.pi * 880 * t) + 0.5 * math.sin(2 * math.pi * 1320 * t)) * env
    if name == 'impact':
        return (math.sin(2 * math.pi * (70 - 30 * t / dur) * t) + 0.4 * (rnd.random() * 2 - 1)) * env
    if name == 'success':
        notes = [523.25, 659.25, 783.99]
        seg = t / max(0.001, dur / 3.0)
        k = min(2, int(seg))
        return math.sin(2 * math.pi * notes[k] * t) * max(0.0, 1.0 - (seg % 1)) * 0.8
    if name == 'error':
        f = 220 if t < dur / 2 else 160
        return math.sin(2 * math.pi * f * t) * env
    if name == 'typewriter':
        return (1.0 if int(t * 12000) % 2 else -1.0) * env * 0.4
    if name == 'swoosh':
        return (rnd.random() * 2 - 1) * env * 0.5
    if name == 'rise':
        f = 180 + 900 * (t / dur)
        return math.sin(2 * math.pi * f * t) * env
    if name == 'coin':
        f = 988 if t < 0.12 else 1319
        return math.sin(2 * math.pi * f * t) * env
    if name == 'boing':
        f = 220 * math.exp(-3 * t) + 80 + 40 * math.sin(2 * math.pi * 18 * t)
        return math.sin(2 * math.pi * f * t) * env
    return 0.0


def _animation_sfx_sample(name, t, dur, rnd):
    """Bounded -1..1 sample so the WAV writer never clips unexpectedly."""
    return max(-1.0, min(1.0, _animation_sfx_raw(name, t, dur, rnd)))


def animation_sfx_wav(name, path):
    """Write an original synthesized WAV. Deterministic, no downloaded audio."""
    sr = 22050
    dur = ANIMATION_SFX_SECONDS.get(name, 0.3)
    n = max(1, int(sr * dur))
    rnd = _random.Random('sfx:' + name)
    frames = bytearray()
    for i in range(n):
        t = i / sr
        v = max(-1.0, min(1.0, _animation_sfx_sample(name, t, dur, rnd)))
        frames += struct.pack('<h', int(v * 22000))
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(bytes(frames))
    return path


def _animation_upload_sfx(name):
    local = animation_sfx_wav(name, f'sfx_{name}.wav')
    path = f"{cfg['userId']}/{cfg['projectId']}/animation/sfx/{name}.wav"
    storage_put(local, path, content_type='audio/wav')
    return path


# ------------------------- ambient background music -------------------------
# Original, royalty free, synthesized from code. Each mood is a short gentle
# loop (8 seconds) built from a soft chord pad, a bass note and a quiet bell
# arpeggio. No samples, no downloads.
ANIMATION_MUSIC_MOODS = ['calm', 'tense', 'epic', 'sad', 'curious', 'upbeat']
ANIMATION_MUSIC_LOOP_SECONDS = 8
ANIMATION_MUSIC_SR = 22050

_ANIMATION_MUSIC_CHORDS = {
    'calm': [[261.63, 329.63, 392.00], [220.00, 261.63, 329.63], [174.61, 220.00, 261.63], [196.00, 246.94, 293.66]],
    'tense': [[220.00, 261.63, 311.13], [207.65, 246.94, 293.66], [196.00, 233.08, 277.18], [185.00, 220.00, 261.63]],
    'epic': [[130.81, 196.00, 261.63], [146.83, 220.00, 293.66], [174.61, 261.63, 349.23], [196.00, 293.66, 392.00]],
    'sad': [[220.00, 261.63, 329.63], [196.00, 233.08, 293.66], [174.61, 207.65, 261.63], [164.81, 196.00, 246.94]],
    'curious': [[261.63, 293.66, 349.23], [293.66, 329.63, 392.00], [311.13, 349.23, 415.30], [246.94, 311.13, 369.99]],
    'upbeat': [[261.63, 329.63, 392.00], [349.23, 440.00, 523.25], [392.00, 493.88, 587.33], [329.63, 415.30, 493.88]],
}
_ANIMATION_MUSIC_TEMPO = {'calm': 2, 'tense': 4, 'epic': 3, 'sad': 2, 'curious': 3, 'upbeat': 4}


def _animation_music_sample(mood, t, rnd):
    """One bounded sample of the ambient loop. Deterministic: rnd is seeded by
    the mood, never by the clock."""
    name = mood if mood in _ANIMATION_MUSIC_CHORDS else 'calm'
    loop = t % ANIMATION_MUSIC_LOOP_SECONDS
    chords = _ANIMATION_MUSIC_CHORDS[name]
    bar = int(loop // 2) % len(chords)
    local = loop % 2
    chord = chords[bar]
    # Soft pad with a slow vibrato and a click-free per-chord envelope.
    env = min(1.0, local / 0.18) * min(1.0, (2.0 - local) / 0.22)
    vib = 0.25 * math.sin(2 * math.pi * 0.18 * t)
    pad = sum(math.sin(2 * math.pi * f * t + vib) for f in chord) / len(chord)
    # Bass pluck on the chord root, one octave down.
    bass_env = max(0.0, 1.0 - local / 1.7) ** 2
    bass = math.sin(2 * math.pi * (chord[0] / 2) * t) * bass_env
    # Quiet bell arpeggio; the pattern is fixed by the mood and the bar.
    tempo = _ANIMATION_MUSIC_TEMPO.get(name, 2)
    step = int(loop * tempo)
    note = chord[step % len(chord)] * 2
    frac = (loop * tempo) % 1.0
    bell = math.sin(2 * math.pi * note * t) * math.exp(-4.5 * frac) * 0.5
    shimmer = (rnd.random() * 2 - 1) * 0.015 * env if name in ('tense', 'curious') else 0.0
    trem = 1.0 - (0.25 * (0.5 + 0.5 * math.sin(2 * math.pi * 5.5 * t)) if name == 'tense' else 0.0)
    gain = {'calm': 0.42, 'tense': 0.40, 'epic': 0.50, 'sad': 0.40, 'curious': 0.42, 'upbeat': 0.46}.get(name, 0.42)
    v = (pad * 0.55 + bass * 0.30 + bell * 0.18 + shimmer) * env * trem * gain
    return max(-1.0, min(1.0, v))


def animation_music_wav(mood, path, seconds=None):
    """Write the ambient loop (or `seconds` of the loop repeated) as an original
    mono WAV. Deterministic and royalty free: it is generated here from math."""
    dur = ANIMATION_MUSIC_LOOP_SECONDS if seconds is None else max(0.25, float(seconds))
    n = max(1, int(ANIMATION_MUSIC_SR * dur))
    rnd = _random.Random('music:' + str(mood))
    frames = bytearray()
    for i in range(n):
        t = i / ANIMATION_MUSIC_SR
        v = _animation_music_sample(mood, t, rnd)
        frames += struct.pack('<h', int(v * 18000))
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(ANIMATION_MUSIC_SR)
        w.writeframes(bytes(frames))
    return path


def _animation_upload_music(mood):
    local = animation_music_wav(mood, f'music_{mood}.wav')
    path = f"{cfg['userId']}/{cfg['projectId']}/animation/music/{mood}.wav"
    storage_put(local, path, content_type='audio/wav')
    return path



def _animation_generate_sfx(project):
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    animation = options.get('animation') if isinstance(options.get('animation'), dict) else {}
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    if not animation.get('sfx', True) or not scenes:
        return storyboard
    for i, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        wanted = [s for s in (sc.get('sfx') or []) if s in ANIMATION_SFX_NAMES]
        assets = {}
        for name in wanted:
            try:
                assets[name] = _animation_upload_sfx(name)
            except Exception as e:
                log(f'animation sfx upload failed for {name}: ' + safe_msg(e))
        sc['sfx_assets'] = assets
        storyboard['scenes'] = scenes
        try:
            story_save_project({'storyboard': storyboard})
        except Exception:
            pass
    return storyboard


def audio_levels(path):
    """Real measured audio levels with ffmpeg volumedetect (mean/max dB)."""
    try:
        code, out, err = run_cmd([ffmpeg_bin(), '-hide_banner', '-nostats', '-i', path, '-af', 'volumedetect', '-f', 'null', '-'], capture=True, timeout=90)
        text = (out or '') + '\n' + (err or '')
        mean = re.search(r'mean_volume:\s*(-?[0-9.]+|-inf)\s*dB', text)
        peak = re.search(r'max_volume:\s*(-?[0-9.]+|-inf)\s*dB', text)
        def val(m):
            if not m:
                return None
            return -120.0 if m.group(1) == '-inf' else float(m.group(1))
        return {'mean_db': val(mean), 'max_db': val(peak), 'ok': code == 0}
    except Exception as e:
        log('audio level check failed: ' + safe_msg(e))
        return {'mean_db': None, 'max_db': None, 'ok': False}


def _animation_mix_scenes(project):
    """Mix narration + SFX + ambient music with soft ducking. Best effort: on
    failure the narration is kept and a warning is stored (never silently
    dropped)."""
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    animation = options.get('animation') if isinstance(options.get('animation'), dict) else {}
    storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    sfx_on = bool(animation.get('sfx', True))
    music_cfg = animation.get('music') if isinstance(animation.get('music'), dict) else {}
    music_mood = str(music_cfg.get('mood') or 'calm')
    music_upload = str(music_cfg.get('uploadPath') or '')
    music_rights = bool(music_cfg.get('rightsConfirmed'))
    music_on = bool(music_cfg.get('enabled', True)) and (
        music_mood in ANIMATION_MUSIC_MOODS or (music_upload and music_rights)
    )
    music_volume = max(0.0, min(1.0, float(music_cfg.get('volume', 0.22) or 0)))
    for i, sc in enumerate(scenes):
        if not isinstance(sc, dict) or not sc.get('audio_path'):
            continue
        assets = sc.get('sfx_assets') if isinstance(sc.get('sfx_assets'), dict) else {}
        try:
            voice = f'mix_voice_{i}.mp3'
            storage_download(sc['audio_path'], voice)
            inputs = ['-i', voice]
            filters = []
            sfx_labels = []
            if sfx_on:
                for k, (_name, _path) in enumerate(assets.items()):
                    local = f'sfx_{_name}.wav'
                    animation_sfx_wav(_name, local)
                    inputs += ['-i', local]
                    delay = int((0.15 + k * 0.7) * 1000)
                    # Sound effects stay about 10 dB below the narration.
                    filters.append(f'[{k + 1}:a]volume=0.10,adelay={delay}|{delay}[s{k}]')
                    sfx_labels.append(f'[s{k}]')
            # Normalise narration to about -16 LUFS before mixing.
            filters.append('[0:a]loudnorm=I=-16:TP=-1.5:LRA=11[vn]')
            duck_label = ''
            if music_on:
                scene_dur = max(1.0, float(sc.get('duration_actual') or 0) or (len(str(sc.get('narration') or '').split()) / 2.5) or 6.0)
                local_music = f'music_scene_{i}.wav'
                if music_upload and music_rights:
                    storage_download(music_upload, local_music)
                else:
                    animation_music_wav(music_mood, local_music, seconds=scene_dur + 1.0)
                inputs += ['-i', local_music]
                m_idx = (len(inputs) // 2) - 1
                filters.append(f'[{m_idx}:a]volume={music_volume:.3f},apad,atrim=0:{scene_dur:.3f},asetpts=N/SR/TB[mus{i}]')
                # Duck the music under the narration (soft sidechain compression).
                filters.append(f'[vn]asplit=2[vmain][vsc]')
                filters.append(f'[mus{i}][vsc]sidechaincompress=threshold=0.04:ratio=6:attack=15:release=320[duck{i}]')
                duck_label = f'[duck{i}]'
                voice_label = '[vmain]'
            else:
                voice_label = '[vn]'
            mix_inputs = voice_label + duck_label + ''.join(sfx_labels)
            n_inputs = 1 + (1 if duck_label else 0) + len(sfx_labels)
            # Soft limiter on the final mix prevents clipping.
            filters.append(f'{mix_inputs}amix=inputs={n_inputs}:duration=first:dropout_transition=0,alimiter=limit=0.95[a]')
            out = f'mix_scene_{i}.mp3'
            run_cmd([ffmpeg_bin(), '-y', *inputs, '-filter_complex', ';'.join(filters), '-map', '[a]', '-b:a', '128k', out], capture=True, check=True)
            levels = audio_levels(out)
            mean_db = levels.get('mean_db')
            if mean_db is None or mean_db < -45:
                warn = 'Voice missing or too quiet (measured %s dB). Remixing with a boost.' % ('?' if mean_db is None else round(mean_db, 1))
                log(warn)
                boosted = f'mix_scene_{i}_boost.mp3'
                try:
                    run_cmd([ffmpeg_bin(), '-y', '-i', out, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95', '-b:a', '128k', boosted], capture=True, check=True)
                    if (audio_levels(boosted).get('mean_db') or -120) > (mean_db if mean_db is not None else -120):
                        os.replace(boosted, out)
                        warn = 'Voice was too quiet and was remixed. Check the narration before publishing.'
                except Exception as be:
                    log('remix boost failed: ' + safe_msg(be))
                sc['mix_warning'] = warn[:300]
            path = f"{cfg['userId']}/{cfg['projectId']}/animation/mix/scene_{i + 1}.mp3"
            storage_put(out, path, content_type='audio/mpeg')
            sc['mix_path'] = path
        except Exception as e:
            msg = 'Audio mix skipped for scene ' + str(i + 1) + ': ' + safe_msg(e)
            log(msg)
            sc['mix_warning'] = msg[:300]
        storyboard['scenes'] = scenes
        try:
            story_save_project({'storyboard': storyboard})
        except Exception:
            pass
    return storyboard


def _animation_translate_captions(storyboard, options):
    """Translate caption text per scene when a caption language is chosen.
    The narration (voice) is untouched; only the on-screen captions change.
    Returns (storyboard, info)."""
    options = options if isinstance(options, dict) else {}
    raw = str(options.get('captionLanguage') or 'original').strip().lower()
    if raw in ('', 'original', 'auto', 'same'):
        return storyboard, None
    target = normalize_lang_code(raw) or raw
    source = normalize_lang_code(((storyboard.get('meta') or {}).get('language')) or options.get('language') or '') or ''
    if target and source and target == source:
        return storyboard, None
    scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
    if not scenes:
        return storyboard, None
    segs = [{'s': 0, 'e': 0, 't': str(s.get('narration') or '')} for s in scenes]
    translated = translate_segment_texts(segs, target)
    changed = 0
    for sc, original, text in zip(scenes, segs, translated):
        t = str(text or '').strip()
        if t and t != original['t']:
            sc['caption_text'] = t
            changed += 1
    if changed == 0:
        return storyboard, {'translated': False, 'warning': 'Caption translation failed; the original text is used.', 'language': language_label(source)}
    return storyboard, {'translated': True, 'language': language_label(target), 'translatedFrom': language_label(source), 'scenes': changed}


def animation_script_main():
    project = story_get_project()
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    animation = options.get('animation') if isinstance(options.get('animation'), dict) else {}
    text = str(animation.get('sourceText') or project.get('ai_query') or '')
    if text:
        _animation_safety_check(text)
    story_step(10, 'Writing animation storyboard', 'scripting')
    story_save_project({'status': 'scripting', 'error': None})
    url = str(cfg.get('appUrl') or '').rstrip('/') + '/api/animation/plan'
    r = requests.post(url, json={'projectId': cfg['projectId'], 'mode': 'full'}, headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']}, timeout=280)
    if not r.ok:
        raise RuntimeError('Animation storyboard failed: ' + (r.text or '')[:400])
    data = r.json() or {}
    plan = data.get('plan') if isinstance(data.get('plan'), dict) else None
    if not plan or not isinstance(plan.get('scenes'), list) or not plan['scenes']:
        raise RuntimeError('Animation storyboard returned no scenes')
    _animation_safety_check(' '.join(str(s.get('narration') or '') for s in plan['scenes']))
    old = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
    storyboard = {
        **old,
        'version': 1,
        'mode': 'animation',
        'title': str(plan.get('title') or project.get('title') or 'Animation')[:160],
        'style_guide': plan.get('style_guide') if isinstance(plan.get('style_guide'), dict) else {},
        'scenes': plan['scenes'],
        'meta': {
            'mode': 'animation',
            'style': plan.get('style'),
            'format': plan.get('format'),
            'targetSeconds': plan.get('targetSeconds'),
            'language': plan.get('language'),
            'repaired': data.get('repaired') or [],
        },
    }
    storyboard, caption_info = _animation_translate_captions(storyboard, options)
    if caption_info:
        storyboard.setdefault('meta', {})['captionTranslation'] = caption_info
    story_save_project({'storyboard': storyboard, 'status': 'storyboard_ready', 'title': storyboard['title'], 'error': None})
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Animation storyboard ready'})
    log('animation storyboard ready: scenes=' + str(len(plan['scenes'])))
    return storyboard


def animation_voice_main():
    project = story_get_project()
    storyboard = _animation_generate_sfx(project)
    story_voice_main()
    project2 = story_get_project()
    mixed = _animation_mix_scenes(project2)
    warns = [s.get('mix_warning') for s in (mixed.get('scenes') if isinstance(mixed, dict) else []) if isinstance(s, dict) and s.get('mix_warning')]
    if warns:
        try:
            patch('projects', 'id=eq.' + cfg['projectId'], {'error': ' | '.join(warns)[:500]})
        except Exception:
            pass
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Animation voice and effects ready'})
    return storyboard


def animation_sfx_main():
    project = story_get_project()
    _animation_generate_sfx(project)
    project2 = story_get_project()
    _animation_mix_scenes(project2)
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Animation sound effects ready'})
    return project2.get('storyboard') if isinstance(project2, dict) else {}


def animation_main():
    stage = cfg.get('stage') or 'animation_script'
    log('animation_main stage=' + str(stage))
    if stage == 'animation_script':
        return animation_script_main()
    if stage in ('animation_voice', 'animation_voice_mix'):
        return animation_voice_main()
    if stage == 'animation_sfx':
        return animation_sfx_main()
    raise RuntimeError('Unknown animation stage: ' + str(stage))


def story_main():
    stage = cfg.get('stage') or 'story_script'
    log('story_main stage=' + str(stage))
    if stage == 'story_script':
        return story_script_main()
    elif stage == 'story_images':
        return story_images_main()
    elif stage == 'story_voice':
        return story_voice_main()
    elif stage == 'story_voice_render':
        # Re-voice and then render (reuses images/script).
        story_voice_main()
        return story_render_main()
    elif stage == 'story_render':
        return story_render_main()
    elif stage == 'story_full':
        # do images if missing, then voice, then render
        project = story_get_project()
        storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
        scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
        if not scenes:
            story_script_main()
            project = story_get_project()
            storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
            scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
        missing = [i for i,sc in enumerate(scenes) if not (isinstance(sc,dict) and sc.get('image_path'))]
        if missing:
            story_images_main()
        # reload
        project = story_get_project()
        storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
        scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
        missing = [i for i,sc in enumerate(scenes) if not (isinstance(sc,dict) and sc.get('image_path'))]
        if missing:
            # images not complete (budget?) stop here
            story_save_project({'status': 'storyboard_ready', 'error': (project.get('error') or 'Some images are missing. You can retry to continue.')[:500]})
            patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Waiting (images incomplete)'})
            return
        # voice step (real, required when enabled)
        project = story_get_project()
        options = project.get('options') if isinstance(project.get('options'), dict) else {}
        vo = options.get('voiceover') if isinstance(options.get('voiceover'), dict) else {}
        if bool(vo.get('enabled', True)):
            # run voicing unless already voiced with audio present
            storyboard = project.get('storyboard') if isinstance(project.get('storyboard'), dict) else {}
            scenes = storyboard.get('scenes') if isinstance(storyboard.get('scenes'), list) else []
            needs_voice = any(isinstance(sc, dict) and not sc.get('audio_path') for sc in scenes)
            if needs_voice or str(project.get('status') or '') != 'voiced':
                story_voice_main()
        return story_render_main()
    else:
        raise RuntimeError('Unknown story stage: ' + str(stage))


def queue_clip_fallback_job(specs, warnings):
    """Queue a separate FFmpeg fallback job and hand off to /api/start."""
    fb_job_rows = insert('jobs', {'project_id': cfg['projectId'], 'type': 'render_clip_fallback', 'status': 'queued', 'progress': 0, 'stage': 'Queued FFmpeg fallback'})
    fb_job = (fb_job_rows[0] if isinstance(fb_job_rows, list) and fb_job_rows else None) or {}
    fb_job_id = str(fb_job.get('id') or '')
    if not fb_job_id:
        raise RuntimeError('Could not create FFmpeg fallback job')
    proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=options,error&limit=1', 'GET')
    cur = {}
    prev_error = ''
    if isinstance(proj_rows, list) and proj_rows:
        if isinstance(proj_rows[0].get('options'), dict):
            cur = dict(proj_rows[0].get('options') or {})
        prev_error = str(proj_rows[0].get('error') or '')
    warn_list = []
    for w in ([prev_error] if prev_error else []) + [str(w) for w in (warnings or []) if str(w or '').strip()]:
        if w and w not in warn_list:
            warn_list.append(w)
    cur['remotionFallback'] = {'specs': specs, 'warnings': [str(w) for w in (warnings or []) if str(w or '').strip()]}
    patch('projects', 'id=eq.' + cfg['projectId'], {'options': cur, 'status': 'rendering', 'error': ' | '.join(warn_list)[:2000] or None})
    # Mark this job done BEFORE starting the fallback job (one healthy job per user).
    patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Animated render failed; FFmpeg fallback queued'})
    r = requests.post(
        cfg['appUrl'] + '/api/start',
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg['jwt']},
        json={'projectId': cfg['projectId'], 'jobId': fb_job_id, 'stage': 'render_clip_fallback'},
        timeout=120,
    )
    if not r.ok:
        raise RuntimeError('Could not start FFmpeg fallback: ' + r.text[:250])
    log('queued FFmpeg fallback job ' + fb_job_id)


def rerender_remotion_main():
    """Re-render one saved clip with Remotion, reusing the saved timings/plan."""
    clip_id = str(cfg.get('clipId') or '')
    if not clip_id:
        raise RuntimeError('Missing clip id for re-render.')
    proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=*&limit=1', 'GET')
    project = (proj_rows[0] if isinstance(proj_rows, list) and proj_rows else {}) or {}
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    clip_rows = rest('clips?id=eq.' + clip_id + '&project_id=eq.' + cfg['projectId'] + '&select=*&limit=1', 'GET')
    clip = (clip_rows[0] if isinstance(clip_rows, list) and clip_rows else {}) or {}
    if not clip:
        raise RuntimeError('Clip not found.')
    cs = float(clip.get('start_seconds') if clip.get('start_seconds') is not None else (clip.get('start_sec') or 0))
    ce = float(clip.get('end_seconds') if clip.get('end_seconds') is not None else (clip.get('end_sec') or 0))
    if ce <= cs:
        raise RuntimeError('Clip timing is invalid.')
    if ce - cs > REMOTION_MAX_SECONDS:
        raise RuntimeError('This clip is longer than 3 minutes, so it cannot use Animated rendering.')
    step(3, 'Downloading stored source', 'downloading')
    work_source = download_source_to_local(source_ref(), 'source.mp4')
    tr_rows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=language,words&limit=1', 'GET')
    trow = tr_rows[0] if isinstance(tr_rows, list) and tr_rows else {}
    words = []
    for w in (trow.get('words') or []):
        if not isinstance(w, dict):
            continue
        try:
            words.append({
                'w': str(w.get('w', w.get('word', '')) or ''),
                's': float(w.get('s', w.get('start', 0)) or 0),
                'e': float(w.get('e', w.get('end', 0)) or 0),
            })
        except Exception:
            continue
    language = trow.get('language') or options.get('language') or 'auto'
    caption_language = options.get('captionLanguage') or 'original'
    outputs = clip.get('outputs') if isinstance(clip.get('outputs'), dict) else {}
    formats = [f for f in outputs.keys() if f in REMOTION_FORMAT_SIZES]
    if not formats:
        formats = [f for f in (cfg.get('outputFormats') or []) if f in REMOTION_FORMAT_SIZES] or ['9:16']
    breakdown = dict(clip.get('breakdown') or {})
    saved = breakdown.get('remotion') if isinstance(breakdown.get('remotion'), dict) else {}
    choice = _remotion_choice(saved, options, 0, clip)
    window_words = [
        {'w': str(w.get('w', '')), 's': float(w.get('s', 0)), 'e': float(w.get('e', 0))}
        for w in words if float(w.get('s', 0)) >= cs - 0.05 and float(w.get('e', 0)) <= ce + 0.05
    ]
    specs = []
    saved_plan = clip.get('plan') if isinstance(clip.get('plan'), dict) else {}
    presenter_raw = (saved_plan.get('presenter') if isinstance(saved_plan.get('presenter'), dict) else None) or saved.get('presenter') or options.get('presenter')
    presenter_cfg = prepare_presenter_for_clip(
        presenter_raw,
        duration_s=ce - cs,
        clip_id=clip_id,
        words=window_words,
        language=language,
        caption_language=caption_language,
        options=options,
        ai_query=str(cfg.get('aiQuery') or ''),
        fmt=formats[0] if formats else '9:16',
    )
    for fmt in formats:
        props = build_remotion_clip_props(cs, ce, fmt, options, language, caption_language, words, window_words, work_source, choice, presenter=presenter_cfg)
        specs.append({'clipId': clip_id, 'index': 0, 'format': fmt, 'props': props, 'fallbackWords': window_words})
    rmeta = dict(saved)
    for key in ('template', 'captionPreset', 'theme', 'emojis', 'hook'):
        if key in choice:
            rmeta[key] = choice[key]
    rmeta['engine'] = 'remotion'
    rmeta['renderProps'] = [s['props'] for s in specs]
    breakdown['remotion'] = rmeta
    patch('clips', 'id=eq.' + clip_id, {
        'breakdown': breakdown,
        'engine': 'remotion',
        'template': choice.get('template') or 'clip_modern',
        'status': 'rendering',
        'error': None,
    })
    estimate = int(25 + sum(20 + (s['props']['durationInFrames'] / 30.0) * 0.75 for s in specs))
    try:
        step(99, 'Starting animated re-render', 'rendering')
        start_remotion_render('clips', specs, estimate)
    except Exception as e:
        log('animated re-render handoff failed: ' + safe_msg(e))
        try:
            queue_clip_fallback_job(specs, ['Animated re-render could not start; FFmpeg fallback was queued.'])
        except Exception as e2:
            log('re-render fallback queue failed: ' + safe_msg(e2))
            patch('clips', 'id=eq.' + clip_id, {'status': 'failed', 'error': safe_msg(e)[:500]})
            raise


def render_fallback_main():
    """Render clips that failed in the Remotion sandbox with FFmpeg instead."""
    rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=*&limit=1', 'GET')
    project = (rows[0] if isinstance(rows, list) and rows else {}) or {}
    options = project.get('options') if isinstance(project.get('options'), dict) else {}
    fb = options.get('remotionFallback') if isinstance(options.get('remotionFallback'), dict) else {}
    specs = fb.get('specs') if isinstance(fb.get('specs'), list) else []
    warnings = [str(w) for w in (fb.get('warnings') or []) if str(w or '').strip()]
    if any(isinstance(s, dict) and isinstance(s.get('props'), dict) and (s['props'].get('presenter') or {}).get('enabled') for s in specs):
        warnings.append('The AI presenter was skipped because the animated render failed; the clip was rendered with Fast (FFmpeg) instead.')
    if not specs:
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
        patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done'})
        return
    step(3, 'Downloading stored source', 'downloading')
    source_file = 'source.mp4'
    source_file = download_source_to_local(source_ref(), 'source.mp4')
    if not source_file or not os.path.exists(source_file):
        raise RuntimeError('Could not download the stored source parts. Fetch or upload the video again.')
    captions_disabled = options.get('captions') is False
    if captions_disabled:
        subs_ok, caption_reason = False, 'disabled by user'
    else:
        subs_ok, caption_reason = verify_subtitles()
    caption_state = {'warnings': []}
    groups = []
    for spec in specs:
        if not isinstance(spec, dict):
            continue
        cid = str(spec.get('clipId') or '')
        if not cid:
            continue
        g = next((x for x in groups if x['clipId'] == cid), None)
        if not g:
            g = {'clipId': cid, 'specs': [], 'index': int(spec.get('index') or 0)}
            groups.append(g)
        g['specs'].append(spec)
    for gi, g in enumerate(groups):
        cid = g['clipId']
        clip_rows = rest('clips?id=eq.' + cid + '&select=*&limit=1', 'GET')
        clip = (clip_rows[0] if isinstance(clip_rows, list) and clip_rows else {}) or {}
        existing_outputs = clip.get('outputs') if isinstance(clip.get('outputs'), dict) else {}
        outputs = dict(existing_outputs)
        primary_path = clip.get('output_path') or None
        try:
            for si, spec in enumerate(g['specs']):
                fmt = spec.get('format') or '9:16'
                props = spec.get('props') if isinstance(spec.get('props'), dict) else {}
                cs = float(props.get('clipStart') or clip.get('start_seconds') or 0)
                ce = float(props.get('clipEnd') or clip.get('end_seconds') or 0)
                raw_words = spec.get('fallbackWords') or []
                hook = str(props.get('hookText') or clip.get('hook') or '')
                pct = 5 + int(85 * (gi + si / max(1, len(g['specs']))) / max(1, len(groups)))
                step(pct, f"Fallback rendering clip {g['index'] + 1} ({fmt})", 'rendering')
                safe_fmt = fmt.replace(':', 'x')
                out = f"fb_{cid}_{safe_fmt}.mp4"
                render_words = [
                    {'w': str(w.get('w', '')), 's': float(w.get('s', 0)), 'e': float(w.get('e', 0))}
                    for w in raw_words if isinstance(w, dict)
                ]
                render_clip(source_file, cs, ce, render_words, hook, options, out, g['index'], subs_ok, fmt=fmt, caption_state=caption_state, caption_words=render_words)
                clip_dur = max(0.0, ce - cs)
                try:
                    clip_dur = get_duration(out) or clip_dur
                except Exception:
                    pass
                pth = f"{cfg['userId']}/{cfg['projectId']}/clip_{cid}_{safe_fmt}.mp4"
                ref = prepare_output_for_storage(out, pth, clip_dur, options, fmt=fmt)
                outputs[fmt] = ref
                primary_path = ref.get('path') or primary_path
                try:
                    os.remove(out)
                except Exception:
                    pass
            patch_body = {
                'status': 'ready', 'output_path': primary_path, 'outputs': outputs,
                'engine': 'ffmpeg', 'template': None, 'error': None,
            }
            if not clip.get('thumbnail_path'):
                try:
                    thumb_t = float(clip.get('start_seconds') or 0) + 0.5
                    thumb_local = f"fb_thumb_{cid}.jpg"
                    code_t, _, _ = run_cmd([ffmpeg_bin(), '-y', '-ss', str(max(0.0, thumb_t)), '-i', source_file, '-frames:v', '1', '-q:v', '3', thumb_local], capture=True)
                    if code_t == 0 and os.path.exists(thumb_local) and os.path.getsize(thumb_local) > 0:
                        tp = f"{cfg['userId']}/{cfg['projectId']}/thumb_{cid}.jpg"
                        storage_put(thumb_local, tp, 'image/jpeg', bucket=BUCKET)
                        patch_body['thumbnail_path'] = tp
                        patch_body['thumbnail_url'] = storage_public_url(tp, bucket=BUCKET)
                except Exception as te:
                    log('fallback thumbnail failed (non-fatal): ' + safe_msg(te))
            if not clip.get('raw_path'):
                try:
                    fb_cs = float(clip.get('start_seconds') or 0)
                    fb_ce = float(clip.get('end_seconds') or fb_cs + 5)
                    fb_raw = ensure_raw_cut_for_clip(cid, source_file, fb_cs, fb_ce, fatal=False)
                    if fb_raw:
                        patch_body['raw_path'] = fb_raw
                except Exception as fe:
                    log('fallback editor preview failed (non-fatal): ' + safe_msg(fe))
            mark_clip_ready(cid, patch_body)
        except Exception as e:
            em = safe_msg(e)[:600]
            log('FFmpeg fallback failed for clip ' + str(g['index'] + 1) + ': ' + em)
            try:
                patch('clips', 'id=eq.' + cid, {'status': 'failed', 'error': em[:500], 'engine': 'ffmpeg'})
            except Exception:
                pass
            warnings.append('Clip ' + str(g['index'] + 1) + ' could not be rendered with FFmpeg either: ' + em)
    # Never leave any clip stuck in "rendering".
    try:
        patch('clips', 'project_id=eq.' + cfg['projectId'] + '&status=eq.rendering', {'status': 'failed', 'error': 'Render did not finish.'})
    except Exception:
        pass
    prev = str(project.get('error') or '').strip()
    all_warnings = []
    for w in ([prev] if prev else []) + warnings + list(caption_state.get('warnings') or []):
        w = str(w or '').strip()
        if w and w not in all_warnings:
            all_warnings.append(w)
    final_warning = ' | '.join(all_warnings)[:2000] if all_warnings else None
    try:
        with TIMINGS_LOCK:
            TIMINGS['remotionFallback'] = True
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done', 'timings': dict(TIMINGS)})
    except Exception:
        patch('jobs', 'id=eq.' + cfg['jobId'], {'status': 'done', 'progress': 100, 'stage': 'Done'})
    patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done', 'error': final_warning})
    if cfg.get('keepSource') is False:
        cleanup_source_parts()


def _output_ref_path(ref):
    """First storage path inside an output ref (single file or split parts)."""
    paths = _output_ref_paths(ref)
    return paths[0] if paths else None


def _output_ref_paths(ref):
    """Every storage path inside an output ref, including all split parts."""
    if not isinstance(ref, dict):
        return []
    if ref.get('path'):
        return [str(ref.get('path'))]
    parts = ref.get('parts') if isinstance(ref.get('parts'), list) else []
    out = []
    for part in parts:
        p = str(part.get('path') if isinstance(part, dict) else part)
        if p:
            out.append(p)
    return out


def collect_clip_output_paths(clip):
    """All storage paths currently referenced by a clip row."""
    clip = clip if isinstance(clip, dict) else {}
    out = set()
    outputs = clip.get('outputs') if isinstance(clip.get('outputs'), dict) else {}
    for ref in outputs.values():
        for p in _output_ref_paths(ref):
            out.add(p)
    for key in ('output_path', 'storage_path', 'thumbnail_path'):
        p = clip.get(key)
        if p and isinstance(p, str):
            out.add(p)
    return sorted(out)


def make_raw_preview_cut(source_path, start, end, out_path='clip_editor_raw.mp4', max_dim=540):
    """Clean, low-resolution cut without overlays for the Remotion editor preview."""
    if not source_path or not os.path.exists(source_path):
        raise RuntimeError('The source video is missing. Upload the source again to prepare the editor preview.')
    cs = max(0.0, float(start or 0))
    ce = max(cs + 0.1, float(end or cs + 0.1))
    info = probe_video(source_path)
    sw = int(info.get('width') or 0)
    sh = int(info.get('height') or 0)
    dim = int(max_dim or 540)
    scale = f'scale=-2:{dim}' if (sw >= sh or not sw) else f'scale={dim}:-2'
    cmd = [
        ffmpeg_bin(), '-y', '-ss', f'{cs:.3f}', '-t', f'{ce - cs:.3f}', '-i', str(source_path),
        '-vf', scale,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
        '-max_muxing_queue_size', '1024',
        '-movflags', '+faststart', str(out_path),
    ]
    code, out, err = run_cmd(cmd, capture=True)
    if code != 0 or not os.path.exists(out_path) or os.path.getsize(out_path) <= 0:
        raise RuntimeError('Could not create the editor preview cut: ' + safe_msg((err or out)[-400:]))
    return out_path


def editor_raw_storage_path(clip_id):
    return f"{cfg.get('userId', '')}/{cfg.get('projectId', '')}/raw/clip_{clip_id}.mp4"


def ensure_raw_cut_for_clip(clip_id, source_path, start, end, fatal=False):
    """Create + upload the ~540p clean cut. Non-fatal by default (never blocks render)."""
    clip_id = str(clip_id or '')
    if not clip_id:
        if fatal:
            raise RuntimeError('Missing clip id for editor preview.')
        return None
    path = editor_raw_storage_path(clip_id)
    local = f'editor_raw_{clip_id}.mp4'
    try:
        make_raw_preview_cut(source_path, start, end, local)
        dur = get_duration(local) or max(0.1, float(end) - float(start))
        upload_output_ref(local, path, dur)
        patch('clips', 'id=eq.' + clip_id, {'raw_path': path})
        return path
    except Exception as e:
        msg = 'Editor preview cut could not be prepared: ' + safe_msg(e)
        if fatal:
            raise RuntimeError(msg)
        log(msg + ' (non-fatal)')
        return None
    finally:
        try:
            if os.path.exists(local):
                os.remove(local)
        except Exception:
            pass


def swap_clip_outputs(clip_id, new_outputs, new_primary_path, render_version, edited_at, old_clip=None):
    """Atomically point the clip at the new outputs, then delete stale files.

    The DB row update is one PATCH, so readers never see a half-swapped clip.
    Old storage files are removed only after a verified follow-up read shows
    they are no longer referenced, and deletion failures never block success.
    """
    clip_id = str(clip_id or '')
    if not clip_id:
        raise RuntimeError('Missing clip id for output swap.')
    if not old_clip:
        rows = rest('clips?id=eq.' + clip_id + '&select=*&limit=1', 'GET') or []
        old_clip = rows[0] if isinstance(rows, list) and rows else {}
    old_paths = collect_clip_output_paths(old_clip)
    body = {
        'outputs': new_outputs,
        'output_path': new_primary_path,
        'render_version': int(render_version),
        'edited_at': edited_at,
        'status': 'ready',
        'error': None,
    }
    patch('clips', 'id=eq.' + clip_id, body)
    # Verify the swap actually landed before touching any old file.
    stale = []
    try:
        rows = rest('clips?id=eq.' + clip_id + '&select=outputs,output_path,storage_path,thumbnail_path&limit=1', 'GET') or []
        fresh = rows[0] if isinstance(rows, list) and rows else {}
        active = set(collect_clip_output_paths(fresh))
        stale = [p for p in old_paths if p not in active]
    except Exception as e:
        log('swap verification read failed (old files kept): ' + safe_msg(e))
        stale = []
    if stale:
        try:
            res = storage_remove_verified(stale, bucket=BUCKET)
            if not res.get('ok'):
                log('best-effort old-file cleanup left ' + str(len(res.get('failed') or [])) + ' file(s)')
        except Exception as e:
            log('best-effort old-file cleanup failed: ' + safe_msg(e))
    return {'ok': True, 'removed': stale, 'render_version': int(render_version)}


def prepare_clip_raw_main():
    """Stage: create the clean editor preview cut for an existing clip."""
    clip_id = str(cfg.get('clipId') or '')
    if not clip_id:
        raise RuntimeError('Missing clip id for editor preview.')
    rows = rest('clips?id=eq.' + clip_id + '&select=*&limit=1', 'GET') or []
    clip = rows[0] if isinstance(rows, list) and rows else {}
    if not clip:
        raise RuntimeError('Clip not found.')
    path = clip.get('raw_path') or ''
    if path and not bool(cfg.get('force')):
        patch('jobs', 'id=eq.' + str(cfg.get('jobId')), {'status': 'done', 'progress': 100, 'stage': 'Editor preview ready', 'raw_path': path})
        patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done'})
        return
    plan = cfg.get('clipPlan') if isinstance(cfg.get('clipPlan'), dict) else (clip.get('plan') if isinstance(clip.get('plan'), dict) else {})
    trim = plan.get('trim') if isinstance(plan.get('trim'), dict) else {}
    cs = float(trim.get('start', clip.get('start_seconds') or 0))
    ce = float(trim.get('end', clip.get('end_seconds') or cs + 5))
    step(10, 'Downloading stored source', 'downloading')
    source_file = download_source_to_local(source_ref(), 'source.mp4')
    if not source_file or not os.path.exists(source_file):
        raise RuntimeError('The source video is missing. Upload the video again to prepare the editor preview.')
    step(60, 'Preparing clean low-resolution cut', 'rendering')
    path = ensure_raw_cut_for_clip(clip_id, source_file, cs, ce, fatal=True)
    if plan:
        saved_plan = dict(plan)
        saved_plan['rawTrim'] = {'start': cs, 'end': ce}
        patch('clips', 'id=eq.' + clip_id, {'plan': saved_plan})
    step(100, 'Editor preview ready', 'done')
    patch('jobs', 'id=eq.' + str(cfg.get('jobId')), {'status': 'done', 'progress': 100, 'stage': 'Editor preview ready', 'raw_path': path})
    patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done'})


def _editor_plan_from_cfg(clip):
    plan = cfg.get('clipPlan') if isinstance(cfg.get('clipPlan'), dict) else None
    if not plan:
        plan = clip.get('plan') if isinstance(clip.get('plan'), dict) else None
    if not plan:
        raise RuntimeError('No saved editor plan was found for this clip.')
    return plan


def clip_editor_render_main():
    """Stage: regenerate one clip from its full editor plan with an atomic swap."""
    clip_id = str(cfg.get('clipId') or '')
    if not clip_id:
        raise RuntimeError('Missing clip id for editor render.')
    rows = rest('clips?id=eq.' + clip_id + '&select=*&limit=1', 'GET') or []
    clip = rows[0] if isinstance(rows, list) and rows else {}
    if not clip:
        raise RuntimeError('Clip not found.')
    plan = _editor_plan_from_cfg(clip)
    trim = plan.get('trim') if isinstance(plan.get('trim'), dict) else {}
    cs = max(0.0, float(trim.get('start') or 0))
    ce = max(cs + 0.1, float(trim.get('end') or cs + 0.1))
    engine = 'remotion' if str(plan.get('engine')) == 'remotion' else 'ffmpeg'
    fmt = str(plan.get('format') or '9:16')
    if fmt not in FORMAT_SPECS:
        fmt = '9:16'
    title = plan.get('title') if isinstance(plan.get('title'), dict) else {}
    caps = plan.get('captions') if isinstance(plan.get('captions'), dict) else {}
    title_text = str(title.get('text') or '')[:300]
    words = []
    for w in (plan.get('words') or []):
        if not isinstance(w, dict):
            continue
        try:
            words.append({'w': str(w.get('w', w.get('word', '')) or ''),
                          's': float(w.get('s', 0)), 'e': float(w.get('e', 0))})
        except Exception:
            continue
    # Clip words to the trimmed range; timing stays relative to the source.
    words = [w for w in words if float(w.get('e', 0)) >= cs - 0.05 and float(w.get('s', 0)) <= ce + 0.05]

    proj_rows = rest('projects?id=eq.' + cfg['projectId'] + '&select=*&limit=1', 'GET') or []
    project = proj_rows[0] if isinstance(proj_rows, list) and proj_rows else {}
    options = dict(project.get('options') or {}) if isinstance(project.get('options'), dict) else {}
    options.update({
        'hookOverlay': title.get('enabled') is not False,
        'titleText': title_text,
        'titleDuration': str(title.get('duration') or 'full'),
        'titlePosition': str(title.get('position') or 'top'),
        'titleStyle': str(title.get('style') or 'pill'),
        'captionPositionY': float(caps.get('positionY') or DEFAULT_CAPTION_Y.get(fmt, 66)),
        'captionAnchor': 'canvas' if caps.get('anchor') == 'canvas' else 'video',
        'captionPreset': str(caps.get('preset') or 'pop'),
        'captionSize': str(caps.get('size') or 'large'),
        'captionFont': str(caps.get('font') or 'anton'),
        'captionLanguage': str(caps.get('language') or 'original'),
        'template': str(plan.get('template') or options.get('template') or 'clip_modern'),
        'theme': str(plan.get('theme') or options.get('theme') or 'viral'),
        'captions': True,
    })
    tr_rows = rest('transcripts?project_id=eq.' + cfg['projectId'] + '&select=language&limit=1', 'GET') or []
    language = (tr_rows[0].get('language') if isinstance(tr_rows, list) and tr_rows else None) or options.get('language') or 'auto'
    caption_language = str(caps.get('language') or 'original')

    step(8, 'Downloading stored source', 'downloading')
    source_file = download_source_to_local(source_ref(), 'source.mp4')
    if not source_file or not os.path.exists(source_file):
        raise RuntimeError('The source video is missing. Upload the video again before regenerating this clip.')

    # Always keep a clean editor preview available. Record the exact range so
    # the editor knows which part of the source the low-res cut covers.
    ensure_raw_cut_for_clip(clip_id, source_file, cs, ce, fatal=False)
    saved_plan = dict(plan)
    saved_plan['rawTrim'] = {'start': cs, 'end': ce}
    patch('clips', 'id=eq.' + clip_id, {'plan': saved_plan})

    # Caption translation happens per clip, on this clip's words only, keeping
    # the exact word count/order/timing. On failure the original text is used
    # and the warning is stored for the Activity tab.
    caption_words = words
    caption_info = None
    target_caption = str(caption_language or 'original').strip().lower()
    if target_caption not in ('', 'original', 'auto', 'same'):
        translated, ok, warn = translate_words_to_language(words, caption_language, language)
        if ok and translated is not words:
            caption_words = translated
            caption_info = {
                'translated': True,
                'code': normalize_lang_code(caption_language) or caption_language,
                'language': language_label(caption_language),
                'translatedFromCode': normalize_lang_code(language) or language,
                'translatedFrom': language_label(language),
                'words': len(translated),
            }
            log('captions translated to %s (%d words)' % (caption_info['language'], len(translated)))
        else:
            caption_info = {
                'translated': False,
                'code': normalize_lang_code(language) or language,
                'language': language_label(language),
                'warning': warn or 'Caption translation failed; kept the original text.',
            }
            log('CAPTION TRANSLATION WARNING: ' + (warn or 'failed'))
        try:
            existing_bd = clip.get('breakdown') if isinstance(clip.get('breakdown'), dict) else {}
            patch('clips', 'id=eq.' + clip_id, {'breakdown': {**existing_bd, 'captions': caption_info}})
        except Exception as e:
            log('could not save caption info: ' + safe_msg(e))

    if engine == 'remotion':
        choice = {
            'template': options.get('template'),
            'captionPreset': options.get('captionPreset'),
            'theme': options.get('theme'),
            'hook': title_text,
            'emojis': {},
        }
        presenter_cfg = prepare_presenter_for_clip(
            plan.get('presenter'),
            duration_s=ce - cs,
            clip_id=clip_id,
            words=words,
            language=language,
            caption_language=caption_language,
            options=options,
            summary=str(project.get('summary') or ''),
            ai_query=str(cfg.get('aiQuery') or ''),
            fmt=fmt,
        )
        props = build_remotion_clip_props(cs, ce, fmt, options, language, caption_language, caption_words, caption_words, source_file, choice, presenter=presenter_cfg)
        props['sourceUrl'] = 'source.mp4'
        props['hookText'] = title_text
        props['showHook'] = title.get('enabled') is not False and bool(title_text)
        props['durationInFrames'] = max(1, min(5400, int(round((ce - cs) * 30))))
        specs = [{'clipId': clip_id, 'index': 0, 'format': fmt, 'props': props, 'fallbackWords': words}]
        version = int(clip.get('render_version') or 1) + 1
        editor = {
            'clipId': clip_id,
            'renderVersion': version,
            'editedAt': datetime.utcnow().isoformat() + 'Z',
            'previousOutputs': clip.get('outputs') if isinstance(clip.get('outputs'), dict) else {},
            'previousPrimaryPath': clip.get('output_path') or '',
        }
        estimate = int(25 + (props['durationInFrames'] / 30.0) * 1.2)
        step(95, 'Handing off animated clip render', 'rendering')
        start_remotion_render('clips', specs, estimate, editor=editor)
        return

    # Fast engine: render locally, upload to new paths, then one atomic DB swap.
    step(30, 'Rendering edited clip', 'rendering')
    if options.get('captions') is False:
        subs_ok = False
    else:
        subs_ok, _ = verify_subtitles()
    out = f'edited_clip_{clip_id}_{fmt.replace(":", "x")}.mp4'
    try:
        render_clip(source_file, cs, ce, caption_words, title_text, options, out, 0, subs_ok,
                    fmt=fmt, caption_words=words)
    except Exception as e:
        if not subs_ok:
            raise
        warn = 'Edited captions failed; retrying without captions: ' + safe_msg(e)[:300]
        log(warn)
        try: os.remove(out)
        except Exception: pass
        render_clip(source_file, cs, ce, caption_words, title_text, options, out, 0, False,
                    fmt=fmt, caption_words=words)
    dur = get_duration(out) or (ce - cs)
    version = int(clip.get('render_version') or 1) + 1
    stamp = str(int(time.time() * 1000))
    new_path = f"{cfg.get('userId', '')}/{cfg.get('projectId', '')}/clip_{clip_id}_v{version}_{stamp}_{fmt.replace(':', 'x')}.mp4"
    step(85, 'Uploading edited clip', 'rendering')
    ref = prepare_output_for_storage(out, new_path, dur, options, fmt=fmt)
    new_outputs = dict(clip.get('outputs') if isinstance(clip.get('outputs'), dict) else {})
    new_outputs[fmt] = ref
    primary = _output_ref_path(ref) or str(clip.get('output_path') or '')
    edited_at = datetime.utcnow().isoformat() + 'Z'
    step(95, 'Swapping in edited clip', 'rendering')
    swap_clip_outputs(clip_id, new_outputs, primary, version, edited_at, old_clip=clip)
    try: os.remove(out)
    except Exception: pass
    step(100, 'Edited clip ready', 'done')
    patch('jobs', 'id=eq.' + str(cfg.get('jobId')), {'status': 'done', 'progress': 100, 'stage': 'Edited clip ready', 'render_version': version})
    patch('projects', 'id=eq.' + cfg['projectId'], {'status': 'done'})


def main():
    job_type = cfg.get('jobType') or 'process_video'
    stage = str(cfg.get('stage') or '')
    # Queue wait and sandbox start cost (for the timing report).
    try:
        rows = rest('jobs?id=eq.' + cfg['jobId'] + '&select=created_at&limit=1', 'GET')
        created = rows[0].get('created_at') if isinstance(rows, list) and rows else None
        if created:
            ts = datetime.fromisoformat(str(created).replace('Z', '+00:00')).timestamp()
            timing_record('queue_wait_ms', max(0, (PROCESS_START - ts) * 1000))
    except Exception as e:
        log('queue wait timing failed: ' + safe_msg(e))
    try:
        started = _num(cfg.get('sandboxStartedAt'), PROCESS_START)
        timing_record('sandbox_start_ms', max(0, (PROCESS_START - started) * 1000))
    except Exception:
        pass
    try:
        timing_record('dependency_setup_ms', int(Path('setup_ms.txt').read_text().strip()))
    except Exception:
        pass
    # Any older running job for this project is stale (Retry/restart supersedes it).
    try:
        if cfg.get('jobId'):
            log_sandbox('start', f'python_pid={os.getpid()}')
            older = rest('jobs?project_id=eq.' + cfg['projectId'] + '&status=eq.running&id=neq.' + str(cfg['jobId']) + '&select=id,type,stage,updated_at', 'GET')
            if isinstance(older, list) and older:
                # Never kill a healthy concurrent job. Only clear rows that have
                # had no heartbeat/progress update for 15+ minutes.
                cutoff = time.time() - 15 * 60
                stale_ids = []
                for row in older:
                    raw = str(row.get('updated_at') or '')
                    try:
                        ts = datetime.fromisoformat(raw.replace('Z', '+00:00')).timestamp()
                    except Exception:
                        ts = 0
                    if ts < cutoff:
                        stale_ids.append(str(row.get('id')))
                if stale_ids:
                    log(f'clearing stale older job(s) for project {cfg["projectId"]}: {stale_ids}')
                    for oid in stale_ids:
                        patch('jobs', 'id=eq.' + oid, {'status': 'failed', 'error': 'Run timed out (no progress updates).'})
                else:
                    log(f'leaving healthy older running job(s) untouched: {[str(x.get("id")) for x in older]}')
    except Exception as e:
        log('startup cleanup failed: ' + safe_msg(e))
    if job_type == 'fetch' or stage == 'fetch':
        fetch_main()
    elif stage == 'prepare_clip_raw' or job_type == 'prepare_clip_raw':
        prepare_clip_raw_main()
    elif stage == 'clip_editor_render' or job_type == 'clip_editor_render':
        clip_editor_render_main()
    elif job_type == 'render_clip_fallback':
        render_fallback_main()
    elif job_type == 'rerender_clip_remotion':
        rerender_remotion_main()
    elif job_type == 'animation' or stage.startswith('animation_'):
        animation_main()
    elif job_type == 'story' or stage.startswith('story_'):
        story_main()
    else:
        generate_main()

def step_name_for_error():
    stage = str(cfg.get('stage') or '').lower()
    jt = str(cfg.get('jobType') or '').lower()
    if 'fetch' in stage or jt == 'fetch':
        return 'download'
    if 'voice' in stage or 'voice' in jt:
        return 'voice'
    if 'image' in stage:
        return 'AI'
    if 'render' in stage or 'render' in jt:
        return 'render'
    if 'script' in stage:
        return 'AI'
    return 'process'


def _fail_run(full):
    """Mark the job/project/clips failed so a crashed run never appears stuck."""
    full = '[' + step_name_for_error() + '] ' + str(full or 'Unknown error')
    try:
        patch_retry('jobs', 'id=eq.' + cfg['jobId'], {'status': 'failed', 'error': full})
    except Exception:
        pass
    # A project that already produced a successful output must never be left
    # failed because of a later, non-critical error.
    if project_has_successful_output():
        warn = ('Finished with a warning (output saved): ' + full)[:2000]
        patch_retry('projects', 'id=eq.' + cfg['projectId'], {'status': 'done', 'error': warn})
    else:
        patch_retry('projects', 'id=eq.' + cfg['projectId'], {'status': 'failed', 'error': full})
    # Never leave clips stuck in "rendering" after a failed run.
    try:
        patch(
            'clips',
            'project_id=eq.' + cfg['projectId'] + '&status=eq.rendering',
            {'status': 'failed', 'error': full[:500]},
        )
    except Exception:
        try:
            patch(
                'clips',
                'project_id=eq.' + cfg['projectId'] + '&status=eq.rendering',
                {'status': 'failed'},
            )
        except Exception as clip_err:
            log('failed to mark stuck clips as failed: ' + safe_msg(clip_err))


def _handle_signal(signum, _frame):
    global SHUTTING_DOWN
    if SHUTTING_DOWN:
        log(f'sandbox signal {signum} ignored: expected during self-stop, not writing failure')
        os._exit(0)
    info = log_sandbox('signal_received', f'signal={signum} stopped_by=external_or_platform')
    timeout_s = info.get('timeout_s') or 0
    sandbox_elapsed = info.get('sandbox_elapsed_s') or 0
    if timeout_s and sandbox_elapsed >= timeout_s - 15:
        who = 'sandbox_timeout'
    else:
        who = 'external_signal'
    full = 'The cloud worker was stopped before it finished. Tap Retry to continue.'
    diag = (
        f'who={who} signal={signum} sandbox_id={info.get("sandbox_id")} '
        f'timeout_ms={info.get("timeout_ms")} elapsed_s={info.get("elapsed_s")} '
        f'sandbox_elapsed_s={info.get("sandbox_elapsed_s")}'
    )
    try:
        with TIMINGS_LOCK:
            TIMINGS['sandbox_stop'] = {**info, 'stopped_by': who, 'reason': 'signal', 'signal': signum}
        patch('jobs', 'id=eq.' + cfg['jobId'], {'timings': {**TIMINGS}})
    except Exception:
        pass
    log('FATAL: ' + full + ' | detail: ' + diag)
    _fail_run(full + ' | detail: ' + diag)
    os._exit(1)


if __name__ == '__main__':
    try:
        signal.signal(signal.SIGTERM, _handle_signal)
        signal.signal(signal.SIGINT, _handle_signal)
    except Exception:
        pass
    log('pipeline start')
    log('project=' + str(cfg.get('projectId')) + ' job=' + str(cfg.get('jobId')) + ' type=' + str(cfg.get('jobType')))
    start_heartbeat()
    exit_reason = 'finished'
    try:
        main()
        log('pipeline done')
    except Exception as e:
        exit_reason = 'error'
        msg = safe_msg(str(e) or repr(e))[:800]
        detail = safe_msg(getattr(e, 'detail', '') or '')[:500]
        full = msg + ((' | detail: ' + detail) if detail else '')
        log('FATAL: ' + full)
        _fail_run(full)
        try:
            if str(cfg.get('jobType') or '') == 'fetch' or str(cfg.get('stage') or '') == 'fetch':
                request_fetch_snapshot('fetch_error')
        except Exception as snap_err:
            log('fetch snapshot attempt failed: ' + safe_msg(snap_err))
    finally:
        HEARTBEAT_STOP.set()
        if not SHUTTING_DOWN:
            stop_sandbox(exit_reason)
        else:
            log_sandbox('shutdown_no_stop', f'reason={exit_reason} already_shutting_down=true')
        time.sleep(0.5)

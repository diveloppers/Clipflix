#!/usr/bin/env python3
"""End-to-end story pipeline test with a real ffmpeg render and mocked AI/voice/storage.

Run from the repo root: python3 tools/test_story_render_mock.py
It verifies:
  - script + images (mocked AI) and neuron logging
  - real scene-by-scene render + captions + concat
  - scene durations match measured narration and captions
  - resume after an interrupted render reuses finished scenes
  - long/custom chapter flow completes
  - clip insert succeeds against the mock REST layer (Supabase output refs)
"""
import base64
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parents[1]
PIPELINE_DIR = ROOT / 'pipeline'
FFMPEG = shutil.which('ffmpeg') or 'ffmpeg'
FFPROBE = shutil.which('ffprobe') or 'ffprobe'

STATE = {
    'projects': {},
    'jobs': {},
    'clips': [],
    'ai_logs': [],
    'transcripts': [],
    'storage': {},
}


def _strip_table(path):
    return path.lstrip('/').split('?', 1)[0]


def _filters(query):
    out = {}
    for k, vals in parse_qs(query).items():
        if k in ('select', 'limit', 'order', 'on_conflict'):
            continue
        out[k] = vals[0]
    return out


def _match(row, flt):
    for k, v in flt.items():
        rv = row.get(k)
        if isinstance(v, str) and v.startswith('eq.'):
            if str(rv) != v[3:]:
                return False
        elif isinstance(v, str) and v.startswith('neq.'):
            if str(rv) == v[4:]:
                return False
        elif isinstance(v, str) and v.startswith('gte.'):
            if str(rv or '') < v[4:]:
                return False
        elif isinstance(v, str) and v.startswith('lte.'):
            if str(rv or '') > v[4:]:
                return False
    return True


def _table_rows(table):
    if table == 'projects':
        return list(STATE['projects'].values())
    if table == 'jobs':
        return list(STATE['jobs'].values())
    if table in ('clips', 'ai_logs', 'transcripts'):
        return STATE[table]
    return []


def _find_rows(table, flt):
    return [r for r in _table_rows(table) if _match(r, flt)]


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def _send(self, code, body=b'', ctype='application/json'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode('utf-8')
        elif isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _read_body(self):
        n = int(self.headers.get('Content-Length') or 0)
        return self.rfile.read(n) if n else b''

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path.startswith('/rest/v1/'):
            table = _strip_table(u.path[len('/rest/v1/'):])
            flt = _filters(u.query)
            rows = _find_rows(table, flt)
            if 'limit' in q:
                try:
                    rows = rows[:int(q['limit'][0])]
                except Exception:
                    pass
            return self._send(200, rows)
        if u.path.startswith('/storage/v1/object/public/clips/'):
            key = u.path[len('/storage/v1/object/public/clips/'):]
        elif u.path.startswith('/storage/v1/object/clips/'):
            key = u.path[len('/storage/v1/object/clips/'):]
        else:
            return self._send(404, {'error': 'not found'})
        data = STATE['storage'].get(key)
        if data is None:
            return self._send(404, {'error': 'missing'})
        return self._send(200, data, 'application/octet-stream')

    def do_POST(self):
        u = urlparse(self.path)
        body = self._read_body()
        if u.path.startswith('/storage/v1/object/list/'):
            bucket = u.path[len('/storage/v1/object/list/'):]
            payload = json.loads(body.decode('utf-8') or '{}')
            prefix = str(payload.get('prefix') or '').strip('/')
            limit = int(payload.get('limit') or 1000)
            offset = int(payload.get('offset') or 0)
            entries = {}
            for key, data in STATE['storage'].items():
                if prefix:
                    if not key.startswith(prefix + '/'):
                        continue
                    rel = key[len(prefix) + 1:]
                else:
                    rel = key
                if not rel:
                    continue
                first, sep, rest = rel.partition('/')
                if sep:
                    entries[first] = {'name': first, 'id': None, 'metadata': None}
                else:
                    meta = entries.get(first, {}).get('metadata')
                    if meta is None:
                        entries[first] = {'name': first, 'id': 'obj-' + first, 'metadata': {'size': len(data)}}
            rows = list(entries.values())[offset:offset + limit]
            return self._send(200, rows)
        if u.path.startswith('/storage/v1/object/') and u.path.endswith('/delete'):
            bucket = u.path[len('/storage/v1/object/'):-len('/delete')]
            payload = json.loads(body.decode('utf-8') or '{}')
            prefixes = payload.get('prefixes') or []
            for key in prefixes:
                STATE['storage'].pop(str(key).strip('/'), None)
            return self._send(200, [])
        if u.path.startswith('/rest/v1/'):
            table = _strip_table(u.path[len('/rest/v1/'):])
            payload = json.loads(body.decode('utf-8') or 'null')
            items = payload if isinstance(payload, list) else [payload]
            created = []
            for item in items:
                row = dict(item or {})
                if table == 'projects':
                    pid = row.get('id') or str(uuid.uuid4())
                    row['id'] = pid
                    row.setdefault('created_at', time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
                    row.setdefault('updated_at', row['created_at'])
                    STATE['projects'][pid] = {**STATE['projects'].get(pid, {}), **row}
                    created.append(STATE['projects'][pid])
                elif table == 'jobs':
                    jid = row.get('id') or str(uuid.uuid4())
                    row['id'] = jid
                    now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
                    row.setdefault('created_at', now)
                    row.setdefault('updated_at', now)
                    STATE['jobs'][jid] = {**STATE['jobs'].get(jid, {}), **row}
                    created.append(STATE['jobs'][jid])
                else:
                    row.setdefault('id', str(uuid.uuid4()))
                    row.setdefault('created_at', time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
                    STATE[table].append(row)
                    created.append(row)
            return self._send(201, created if isinstance(payload, list) else created[0])
        if u.path.startswith('/storage/v1/object/clips/'):
            key = u.path[len('/storage/v1/object/clips/'):]
            STATE['storage'][key] = body
            return self._send(200, {'Key': key})
        return self._send(404, {'error': 'not found'})

    def do_PUT(self):
        u = urlparse(self.path)
        body = self._read_body()
        prefix = '/storage/v1/object/'
        if not u.path.startswith(prefix):
            return self._send(404, {'error': 'not found'})
        parts = u.path[len(prefix):].split('/', 1)
        if len(parts) != 2:
            return self._send(404, {'error': 'not found'})
        bucket, key = parts[0], parts[1]
        if bucket in ('clips', 'sources'):
            STATE['storage'][key] = body
            return self._send(200, {'Key': key})
        return self._send(404, {'error': 'not found'})

    def do_PATCH(self):
        u = urlparse(self.path)
        body = self._read_body()
        if not u.path.startswith('/rest/v1/'):
            return self._send(404, {'error': 'not found'})
        table = _strip_table(u.path[len('/rest/v1/'):])
        payload = json.loads(body.decode('utf-8') or '{}')
        flt = _filters(u.query)
        rows = _find_rows(table, flt)
        for r in rows:
            r.update(payload)
            if table in ('projects', 'jobs'):
                r['updated_at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        return self._send(200, rows)

    def do_DELETE(self):
        u = urlparse(self.path)
        if not u.path.startswith('/rest/v1/'):
            return self._send(404, {'error': 'not found'})
        table = _strip_table(u.path[len('/rest/v1/'):])
        flt = _filters(u.query)
        rows = _find_rows(table, flt)
        if table in ('clips', 'ai_logs', 'transcripts'):
            keep = [r for r in STATE[table] if r not in rows]
            STATE[table] = keep
        return self._send(200, [])


def start_server():
    srv = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv


def ffprobe_duration(path):
    out = subprocess.check_output([
        FFPROBE, '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', str(path),
    ], text=True)
    return float(out.strip().splitlines()[-1])


def make_jpeg(path):
    subprocess.run([
        FFMPEG, '-y', '-f', 'lavfi', '-i', 'color=c=#3366cc:s=1024x1024', '-frames:v', '1', str(path),
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return path.read_bytes()


def make_mp3_bytes(text, out_path):
    words = max(1, len(str(text).split()))
    dur = max(1.0, min(4.0, 0.75 + 0.18 * words))
    subprocess.run([
        FFMPEG, '-y', '-f', 'lavfi', '-i', f'sine=frequency=440:duration={dur:.3f}',
        '-c:a', 'libmp3lame', '-b:a', '64k', str(out_path),
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return dur, out_path.read_bytes()


def parse_ass_end(path):
    # Last Dialogue end timestamp in h:mm:ss.cc
    end = None
    for line in Path(path).read_text(encoding='utf-8').splitlines():
        if not line.startswith('Dialogue:'):
            continue
        parts = line.split(',', 3)
        if len(parts) < 3:
            continue
        ts = parts[2].strip()
        h, m, s = ts.split(':')
        end = int(h) * 3600 + int(m) * 60 + float(s)
    return end


def main():
    base = Path('/data/data/com.termux/files/usr/tmp/opencode')
    if not base.exists():
        base = Path(tempfile.mkdtemp(prefix='clipflix-test-'))
    workroot = base / f'story_render_test_{int(time.time())}'
    workroot.mkdir(parents=True, exist_ok=True)
    workdir = workroot / 'run'
    workdir.mkdir()
    shutil.copytree(PIPELINE_DIR / 'fonts', workdir / 'fonts')
    dummy_jpg = workroot / 'dummy.jpg'
    make_jpeg(dummy_jpg)
    dummy_bytes = dummy_jpg.read_bytes()

    srv = start_server()
    port = srv.server_address[1]
    supabase_url = f'http://127.0.0.1:{port}'

    os.chdir(workdir)
    sys.path.insert(0, str(PIPELINE_DIR))
    import pipeline

    # Patch module globals to point at the mock backend.
    def set_cfg(project_id, job_id, user_id):
        pipeline.cfg = {
            'supabaseUrl': supabase_url,
            'supabaseKey': 'test-key',
            'jwt': 'test-jwt',
            'jobId': job_id,
            'projectId': project_id,
            'userId': user_id,
            'ffmpegPath': FFMPEG,
            'ffprobePath': FFPROBE,
            'elevenlabsKey': 'test-eleven-key',
            'stage': 'story_full',
            'jobType': 'story',
            'appUrl': supabase_url,
        }
        pipeline.H = {
            'apikey': 'test-key',
            'Authorization': 'Bearer test-jwt',
            'Content-Type': 'application/json',
        }

    # ---- Mocked AI / voice ----
    tts_raw_durations = {}
    tts_calls = []
    script_calls = []

    proofread_calls = []

    script_prompts = []

    def _ch_of(tag):
        try:
            return int(tag.split('ch')[-1])
        except Exception:
            return 1

    def fake_llm_json(prompt, system=None, tag='story', **kwargs):
        script_calls.append(tag)
        script_prompts.append({'tag': tag, 'prompt': prompt})
        if tag == 'story-proofread':
            proofread_calls.append(prompt)
            # Return the same scene narrations so proofread keeps text stable.
            import re as _re
            m = _re.search(r'Scenes JSON:\s*(\[.*)', prompt, _re.S)
            try:
                scenes_in = json.loads(m.group(1)) if m else []
            except Exception:
                scenes_in = []
            return {
                'language_code': 'en',
                'scenes': [{'index': it.get('index'), 'narration': it.get('narration')} for it in scenes_in if isinstance(it, dict)],
            }
        if tag.startswith('story-critique'):
            return {
                'hook_score': 82, 'arc_score': 80, 'emotion_score': 75, 'spoken_score': 84,
                'payoff_score': 78, 'image_prompt_score': 86, 'factual_risk': 'low',
                'issues': ['hook could be sharper'], 'must_fix': ['tighten opening'],
                'rewrite_instructions': ['make scene 1 punchier'],
            }
        ch = _ch_of(tag)
        is_long_tag = any(tag.startswith(k) for k in ('story-script-ch', 'story-script-rewrite-ch', 'story-critique-ch'))
        if 'long illustrated story' in prompt or is_long_tag:
            count = 2
        else:
            count = 3
        is_rewrite = 'rewrite' in tag
        scenes = []
        for i in range(count):
            n = len(script_calls) * 10 + i
            scenes.append({
                'narration': (f'Final Chapter {ch} scene {i+1} has 2 clear narrated sentences.' if is_rewrite else f'Draft chapter {ch} scene {i+1}.'),
                'shot_type': 'medium shot',
                'lighting': 'golden-hour rim light',
                'image_prompt': f'medium shot, golden-hour rim light, cinematic illustration scene {n} with consistent blue hero',
                'duration_est': 3.5,
            })
        return {
            'language_code': 'en',
            'title': 'Mock Story',
            'chapter_title': f'Chapter {ch}',
            'style_bible': {
                'characters': 'blue hero with yellow scarf',
                'color_palette': 'blue, yellow',
                'art_style': 'bold cartoon',
                'mood': 'adventurous',
            },
            'scenes': scenes,
        }

    image_calls = []

    def fake_cf_image(prompt, width=1024, height=1024, seed=None, guidance=3.5, timeout=120):
        image_calls.append({'width': width, 'height': height, 'seed': seed, 'prompt': prompt})
        assert '9:16' in str(prompt) or 'frame' in str(prompt).lower(), prompt[:200]
        assert int(width) > 0 and int(height) > 0
        return dummy_bytes

    def fake_fetch_voices():
        return [{'voice_id': 'voice1', 'name': 'Mock Voice', 'category': 'premade', 'labels': {'accent': 'neutral'}}]

    def fake_pick_voice(voices, **kwargs):
        return ('voice1', 'mocked pick', 'Mock Voice', None)

    tts_meta = []

    def fake_tts(text, voice_id, voices_cache, model_id='eleven_multilingual_v2', language_code=None, voice_settings=None, gender=None, want_timestamps=False):
        tts_calls.append(text)
        tts_meta.append({'text': text, 'model_id': model_id, 'language_code': language_code, 'voice_settings': voice_settings, 'want_timestamps': want_timestamps})
        out = workroot / f'tts_{len(tts_calls)}.mp3'
        dur, data = make_mp3_bytes(text, out)
        tts_raw_durations[text] = dur
        # Return (audio, voice_id, voice_name, warning, alignment, model) to match elevenlabs_tts_with_fallback.
        return data, voice_id, 'Mock Voice', None, None, model_id

    orig_pick_voice = pipeline.pick_voice_with_llm
    pipeline.story_llm_json = fake_llm_json
    pipeline.cf_generate_image = fake_cf_image
    pipeline.elevenlabs_fetch_voices = fake_fetch_voices
    pipeline.pick_voice_with_llm = fake_pick_voice
    pipeline.elevenlabs_tts_with_fallback = fake_tts
    pipeline.elevenlabs_best_model = lambda language=None, preferred=None: 'eleven_v4'
    pipeline.sleep = lambda s: None

    def new_project(pid, jid, uid, length_sec, angle, voice_enabled=True, tone='cinematic'):
        project = {
            'id': pid,
            'user_id': uid,
            'title': 'Mock Story',
            'source_type': 'idea',
            'source_url': None,
            'status': 'fetched',
            'clip_length': '30-60',
            'quality': '1080',
            'options': {
                'outputType': 'story',
                'language': 'en',
                'captionSize': 'large',
                'hookOverlay': False,
                'voiceover': {
                    'enabled': voice_enabled,
                    'mode': 'auto',
                    'voiceId': '',
                    'mix': 'replace',
                    'volume': 1.0,
                    'language': 'same',
                },
                'story': {
                    'angle': angle,
                    'angleText': 'custom dramatic test angle',
                    'tone': tone,
                    'lengthSec': length_sec,
                    'artStyle': 'bold_cartoon',
                    'format': '9:16',
                    'captions': True,
                    'voiceEnabled': voice_enabled,
                    'voiceMode': 'auto',
                    'ideaText': 'A short test story about a blue hero.',
                    'captionSize': 'large',
                    'language': 'en',
                    'rightsOk': True,
                },
            },
        }
        STATE['projects'][pid] = project
        STATE['jobs'][jid] = {
            'id': jid,
            'project_id': pid,
            'user_id': uid,
            'type': 'story',
            'status': 'queued',
            'progress': 0,
            'stage': None,
        }
        set_cfg(pid, jid, uid)

    def verify_rendered(pid, jid, expect_scenes):
        proj = STATE['projects'][pid]
        sb = proj.get('storyboard') or {}
        scenes = sb.get('scenes') or []
        assert len(scenes) == expect_scenes, (len(scenes), expect_scenes)
        clips = [c for c in STATE['clips'] if c.get('project_id') == pid]
        assert len(clips) == 1, clips
        clip = clips[0]
        assert clip.get('status') == 'ready'
        assert 'public_url' in clip and 'storage_path' in clip
        assert 'blob_url' not in clip
        assert clip.get('duration', 0) > 0
        final_path = workdir / f'final_{pid}.mp4'
        # download final from mock public URL
        out_url = clip.get('public_url') or (clip.get('outputs') or {}).get('9:16', {}).get('url')
        if out_url.startswith(supabase_url):
            key = out_url.split('/storage/v1/object/public/clips/', 1)[1]
            final_path.write_bytes(STATE['storage'][key])
            final_dur = ffprobe_duration(final_path)
        else:
            final_dur = clip.get('duration')
        sum_dur = 0.0
        for i, sc in enumerate(scenes):
            dur = float(sc.get('duration_actual') or 0)
            assert dur > 0.5, sc
            spoken = pipeline.normalize_narration_for_tts(sc['narration'], 'en', None)
            raw_req = tts_raw_durations.get(spoken) or tts_raw_durations.get(sc['narration'])
            assert raw_req is not None, (sc['narration'], spoken)
            # Scene must be at least as long as measured narration (plus small tail), not cut off.
            assert dur >= raw_req - 0.05, (i, dur, raw_req)
            assert dur <= raw_req + 0.6, (i, dur, raw_req)
            assert sc.get('render_path'), f'scene {i+1} not checkpointed'
            scene_local = workdir / f'dl_scene_{pid}_{i+1}.mp4'
            scene_local.write_bytes(STATE['storage'][sc['render_path']])
            scene_dur = ffprobe_duration(scene_local)
            assert abs(scene_dur - dur) <= 0.2, (i, scene_dur, dur)
            # caption ASS for this scene exists and ends at the scene duration
            ass_files = list(workdir.glob(f'story_scene_{i+1}_*.ass'))
            assert ass_files, f'missing ASS for scene {i+1}'
            ass_end = parse_ass_end(ass_files[-1])
            assert ass_end is not None and abs(ass_end - dur) <= 0.15, (i, ass_end, dur)
            sum_dur += dur
        assert abs(final_dur - sum_dur) <= 0.4, (final_dur, sum_dur)
        logs = [r for r in STATE['ai_logs'] if r.get('project_id') == pid and r.get('model') == 'cloudflare-flux-2-klein-4b']
        assert len(logs) == expect_scenes, len(logs)
        assert all((r.get('input_tokens') or 0) > 0 for r in logs)
        assert all((r.get('raw') or {}).get('width') == 720 and (r.get('raw') or {}).get('height') == 1280 for r in logs)
        used = pipeline.story_today_neurons_used()
        assert used > 0, used
        print(f'[ok] {pid}: {len(scenes)} scenes, final={final_dur:.2f}s, captions+voice synced, neurons={used:.0f}')
        return scenes, clip

    try:
        # ---------- Voice auto-pick respects gender ----------
        fb_m = pipeline.elevenlabs_pick_premade_fallback([], gender='male')
        fb_f = pipeline.elevenlabs_pick_premade_fallback([], gender='female')
        assert fb_m and fb_m.get('name') == 'Adam' and fb_m.get('id')
        assert fb_f and fb_f.get('name') == 'Rachel' and fb_f.get('id')
        sample_voices = [
            {'voice_id': 'm1', 'name': 'Male One', 'category': 'premade', 'labels': {'gender': 'male'}},
            {'voice_id': 'f1', 'name': 'Female One', 'category': 'premade', 'labels': {'gender': 'female'}},
        ]
        prompt_holder = {}
        old_llm = pipeline.llm
        pipeline.llm = lambda prompt, **kw: (prompt_holder.setdefault('p', prompt), {'voice_id': 'm1', 'reason': 'test'})[1]
        try:
            vid, reason, name, err = orig_pick_voice(sample_voices, video_summary='t', topics=[], language='en', clip_tone='x', caption_language='en', gender='male')
            assert vid == 'm1' and name == 'Male One'
            assert 'Required voice gender: male' in prompt_holder['p']
            assert 'Female One' not in prompt_holder['p']
            # A mismatched LLM pick must be rejected.
            pipeline.llm = lambda prompt, **kw: {'voice_id': 'f1', 'reason': 'wrong'}
            vid2, _, _, err2 = orig_pick_voice(sample_voices, video_summary='t', topics=[], language='en', clip_tone='x', caption_language='en', gender='male')
            assert vid2 is None, (vid2, err2)
        finally:
            pipeline.llm = old_llm
        print('[ok] auto voice pick respects gender')

        # ---------- Image format / neuron estimate helpers ----------
        assert pipeline.story_image_dimensions('9:16') == (720, 1280)
        assert pipeline.story_image_dimensions('16:9') == (1280, 720)
        assert pipeline.story_image_dimensions('1:1') == (1024, 1024)
        assert pipeline.story_image_dimensions('4:5') == (864, 1080)
        assert round(pipeline.story_estimate_neurons('9:16'), 2) == round(26.05 * 6, 2)
        assert round(pipeline.story_estimate_neurons('1:1'), 2) == round(26.05 * 4, 2)
        assert '9:16' in pipeline.story_frame_instruction('9:16') and 'crop' in pipeline.story_frame_instruction('9:16').lower()
        print('[ok] image format dimensions + neuron estimates')

        # ---------- Narration normalization ----------
        n_en = pipeline.normalize_narration_for_tts('Dr. Smith paid $42.50 for 3 tickets on 2024-03-05 — 50% off & more.', 'en', [{'term': 'Smith', 'say': 'Smyth'}])
        assert 'Doctor' in n_en and 'forty-two dollars' in n_en and 'fifty cents' in n_en
        assert 'March fifth, twenty twenty-four' in n_en and 'fifty percent' in n_en and 'and' in n_en
        assert 'Smyth' in n_en and not any(ch.isdigit() for ch in n_en), n_en
        n_es = pipeline.normalize_narration_for_tts('El 50% de la gente & más', 'es', None)
        assert 'por ciento' in n_es and ' y ' in n_es, n_es
        n_ord = pipeline.normalize_narration_for_tts('1st, 2nd, 3rd, 21st, 20th', 'en', None)
        assert 'first' in n_ord and 'second' in n_ord and 'twenty-first' in n_ord and 'twentieth' in n_ord, n_ord
        print('[ok] narration normalization + pronunciation list')

        # ---------- Short story with interruption + resume ----------
        pid, jid, uid = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
        new_project(pid, jid, uid, length_sec=60, angle='60s_story', voice_enabled=True)
        pipeline.story_script_main()
        pipeline.story_images_main()
        assert len([r for r in STATE['ai_logs'] if r.get('project_id') == pid]) == 3
        assert pipeline.story_today_neurons_used() > 0

        original_render_scene = pipeline._story_render_scene_segment
        render_calls = []
        fail_g = {'value': 1}

        def wrapped_render_scene(scene, g, duration, fmt, captions_on, caption_size, hook_overlay, out_path, **kwargs):
            render_calls.append(g)
            if fail_g['value'] == g:
                fail_g['value'] = None
                raise RuntimeError('simulated interruption at scene 2')
            return original_render_scene(scene, g, duration, fmt, captions_on, caption_size, hook_overlay, out_path, **kwargs)

        pipeline._story_render_scene_segment = wrapped_render_scene
        try:
            pipeline.story_render_main()
            raise AssertionError('expected simulated render interruption')
        except RuntimeError as e:
            assert 'simulated interruption' in str(e), e
        first_calls = list(render_calls)
        assert first_calls == [0, 1], first_calls
        proj = STATE['projects'][pid]
        scenes_after_fail = proj['storyboard']['scenes']
        assert scenes_after_fail[0].get('render_path'), 'scene 1 checkpoint was not saved'
        assert not scenes_after_fail[1].get('render_path')
        print('[ok] simulated interruption after scene 1 checkpoint')

        render_calls.clear()
        tts_before_resume = len(tts_calls)
        pipeline.story_render_main()
        resume_calls = list(render_calls)
        assert 0 not in resume_calls, ('scene 1 was re-rendered instead of resumed', resume_calls)
        assert resume_calls == [1, 2], resume_calls
        # Scenes 2/3 may hit the mocked voice cache; scene 1 must not be re-synthesized.
        assert len(tts_calls) - tts_before_resume <= 2, 'finished scene voice should be reused'
        print('[ok] retry resumed from checkpoint without re-rendering scene 1')
        verify_rendered(pid, jid, 3)

        # ---------- Long + custom angle story ----------
        pid2, jid2, uid2 = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
        new_project(pid2, jid2, uid2, length_sec=180, angle='custom', voice_enabled=True, tone='funny')
        pipeline.story_script_main()
        pipeline.story_images_main()
        pipeline.story_render_main()
        verify_rendered(pid2, jid2, 4)
        assert len(script_calls) >= 3  # short + long chapters
        assert any(t == 'story-critique' for t in script_calls), script_calls
        assert any(t == 'story-script-rewrite' for t in script_calls), script_calls
        assert any(t == 'story-critique-ch2' for t in script_calls), script_calls
        assert any('FUNNY' in p['prompt'] for p in script_prompts if p['tag'] in ('story-script-ch1', 'story-script-rewrite-ch1')), 'tone missing from script prompt'
        # Explainers must carry the strict no-invented-facts rule and be marked explainer.
        pid3, jid3, uid3 = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
        new_project(pid3, jid3, uid3, length_sec=60, angle='5_facts', voice_enabled=False, tone='documentary')
        sb3 = pipeline.story_script_main()
        assert sb3.get('meta', {}).get('explainer') is True
        assert any('Never invent facts' in p['prompt'] for p in script_prompts if p['tag'] in ('story-script', 'story-script-rewrite')), 'explainer fact rule missing'
        print('[ok] explainer fact guard + tone options')
        # rewrite output used and image prompts carry shot type + lighting
        scenes_short = STATE['projects'][pid]['storyboard']['scenes']
        assert all(str(sc.get('narration') or '').startswith('Final Chapter') for sc in scenes_short), scenes_short
        assert all('shot_type' in sc and 'lighting' in sc and 'shot' in sc.get('image_prompt', '').lower() and 'light' in sc.get('image_prompt', '').lower() for sc in scenes_short)
        assert proofread_calls, 'proofread LLM pass was not run'
        assert any(m.get('model_id') == 'eleven_v4' for m in tts_meta), tts_meta[:2]
        assert any(m.get('language_code') == 'en' for m in tts_meta), tts_meta[:2]
        assert all(m.get('voice_settings') for m in tts_meta)
        print('[ok] long/custom story chapters rendered and joined')

        # ---------- Verify migration covers the story clip columns ----------
        mig = (ROOT / 'supabase/migrations/0009_fix_schema_mismatches.sql').read_text()
        for col in ['blob_url', 'public_url', 'storage_path', 'start_sec', 'end_sec', 'duration', 'virality_score', 'hook_text']:
            assert col in mig, col
        print('[ok] migration contains all missing story clip columns')
        print('ALL MOCKED STORY RENDER TESTS PASSED')
    finally:
        pipeline._story_render_scene_segment = original_render_scene if 'original_render_scene' in locals() else pipeline._story_render_scene_segment
        srv.shutdown()
        srv.server_close()


if __name__ == '__main__':
    main()

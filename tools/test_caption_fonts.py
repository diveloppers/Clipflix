#!/usr/bin/env python3
"""Render one real ffmpeg test frame per bundled caption font and verify fallback.

Run from the repo root: python3 tools/test_caption_fonts.py
Frames are written to .artifacts/caption-font-frames (ignored by git).
"""
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIPELINE_DIR = ROOT / 'pipeline'
OUT_DIR = ROOT / '.artifacts' / 'caption-font-frames'
FFMPEG = shutil.which('ffmpeg') or 'ffmpeg'

FONTS = ['anton', 'montserrat', 'poppins', 'bebas_neue', 'bangers', 'noto_sans']


def main():
    os.chdir(PIPELINE_DIR)
    sys.path.insert(0, str(PIPELINE_DIR))
    import pipeline  # noqa: E402

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    words = [
        {'w': 'MAKE', 's': 0.0, 'e': 0.5},
        {'w': 'EVERY', 's': 0.5, 'e': 1.0},
        {'w': 'WORD', 's': 1.0, 'e': 1.5},
        {'w': 'LAND', 's': 1.5, 'e': 2.0},
    ]
    fontsdir = pipeline.fonts_dir_arg()
    results = []
    hashes = {}
    for font_id in FONTS:
        options = {'captionFont': font_id, 'captionSize': 'large', 'captionStyle': 'bold', 'hookOverlay': False}
        info = pipeline.caption_font_for_text('Make every word land', options)
        if not info.get('font_path') or not info.get('family'):
            raise RuntimeError(f'{font_id}: no resolved font')
        if not pipeline.font_file_valid(info['font_path']):
            raise RuntimeError(f'{font_id}: bundled font invalid: {info["font_path"]}')
        ass_path = f'test_frame_{font_id}.ass'
        Path(ass_path).write_text(
            pipeline.make_ass(words, 0, '', options, out_w=1080, out_h=1920, caption_font_info=info),
            encoding='utf-8',
        )
        # Story renderer must also use the selected font.
        story_ass = pipeline.story_build_ass(
            [{'narration': 'Make every word land', 'duration_actual': 2.0}],
            '9:16', 'large', options=options,
        )
        if f'Style: Default,{info["family"]},' not in story_ass:
            raise RuntimeError(f'{font_id}: story ASS did not use {info["family"]}')
        out_png = OUT_DIR / f'{font_id}.png'
        vf = f"subtitles={pipeline.escape_filter_path(ass_path)}:fontsdir={fontsdir}"
        cmd = [
            FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'lavfi', '-i', 'color=size=1080x1920:rate=25:color=0x101014',
            '-vf', vf, '-frames:v', '1', str(out_png),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        try:
            os.remove(ass_path)
        except OSError:
            pass
        if proc.returncode != 0 or not out_png.exists() or out_png.stat().st_size < 1000:
            raise RuntimeError(f'{font_id}: frame render failed: {(proc.stderr or proc.stdout)[-400:]}')
        digest = hashlib.sha256(out_png.read_bytes()).hexdigest()[:12]
        if digest in hashes:
            raise RuntimeError(f'{font_id}: rendered frame is identical to {hashes[digest]}')
        hashes[digest] = font_id
        results.append((font_id, info['family'], info['font_path'].name, out_png.name, out_png.stat().st_size))

    # Fallback checks: Arabic and Cyrillic must use bundled Noto fonts, not display fonts.
    fallbacks = [
        ('arabic', 'مرحبا بالعالم', 'anton', 'Noto Sans Arabic', 'Noto Sans Arabic'),
        ('cyrillic', 'Привет мир', 'bangers', 'Noto Sans', 'Noto Sans'),
    ]
    for name, text, requested, expected_family, expected_token in fallbacks:
        info = pipeline.caption_font_for_text(text, {'captionFont': requested})
        if info.get('family') != expected_family or expected_token not in info.get('family', ''):
            raise RuntimeError(f'{name}: expected fallback {expected_family}, got {info.get("family")}')
        options = {'captionFont': requested, 'captionSize': 'large', 'captionStyle': 'bold', 'hookOverlay': False}
        if name == 'arabic':
            words_fb = [{'w': 'مرحبا', 's': 0.0, 'e': 0.6}, {'w': 'بالعالم', 's': 0.6, 'e': 1.2}]
        else:
            words_fb = [{'w': 'Привет', 's': 0.0, 'e': 0.6}, {'w': 'мир', 's': 0.6, 'e': 1.2}]
        ass_path = f'test_frame_{name}.ass'
        Path(ass_path).write_text(
            pipeline.make_ass(words_fb, 0, '', options, out_w=1080, out_h=1920, caption_font_info=info),
            encoding='utf-8',
        )
        out_png = OUT_DIR / f'fallback_{name}.png'
        vf = f"subtitles={pipeline.escape_filter_path(ass_path)}:fontsdir={fontsdir}"
        proc = subprocess.run([
            FFMPEG, '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'lavfi', '-i', 'color=size=1080x1920:rate=25:color=0x101014',
            '-vf', vf, '-frames:v', '1', str(out_png),
        ], capture_output=True, text=True)
        try:
            os.remove(ass_path)
        except OSError:
            pass
        if proc.returncode != 0 or not out_png.exists() or out_png.stat().st_size < 1000:
            raise RuntimeError(f'{name}: fallback frame render failed: {(proc.stderr or proc.stdout)[-400:]}')
        results.append((f'fallback_{name}', info['family'], info['font_path'].name, out_png.name, out_png.stat().st_size))

    for row in results:
        print('PASS', ' | '.join(str(x) for x in row))
    print(f'\nRendered {len(results)} test frames to {OUT_DIR}')


if __name__ == '__main__':
    main()

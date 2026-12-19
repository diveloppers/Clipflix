#!/usr/bin/env python3
"""Mocks-only tests for per-clip caption translation.

The LLM is mocked: no network, no keys. Checks that translation keeps the exact
word count, order and timing, handles right-to-left text, and always falls back
to the original text with a warning on failure.
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = open(os.path.join(ROOT, 'pipeline', 'pipeline.py'), 'r', encoding='utf-8').read()


def extract_func(name):
    m = re.search(rf'^def {re.escape(name)}\(.*?\n(?=def |\Z)', SRC, re.M | re.S)
    if not m:
        raise SystemExit(f'missing function {name}')
    return m.group(0)


def load(translate):
    ns = {
        'llm': translate,
        'normalize_lang_code': lambda v: str(v or '').strip().lower(),
        'language_label': lambda c: str(c or ''),
        'log': lambda *_: None,
        'safe_msg': lambda e: str(e),
        'NL': '\n',
    }
    exec(extract_func('translate_words_to_language'), ns)
    return ns['translate_words_to_language']


def test_keeps_count_order_and_timing():
    def fake_llm(prompt, **kwargs):
        idx = [int(x) for x in re.findall(r'^\[(\d+)\]', prompt, re.M)]
        return {'lines': [{'i': i, 't': 'ES-' + str(i)} for i in idx]}
    fn = load(fake_llm)
    words = [{'w': 'one', 's': 0.0, 'e': 0.5}, {'w': 'two', 's': 0.5, 'e': 1.0}, {'w': 'three', 's': 1.0, 'e': 1.8}]
    out, ok, warn = fn(words, 'es', 'en')
    assert ok and not warn, (ok, warn)
    assert len(out) == len(words)
    for a, b in zip(out, words):
        assert (a['s'], a['e']) == (b['s'], b['e'])
    assert [w['w'] for w in out] == ['ES-0', 'ES-1', 'ES-2']
    print('ok translation keeps count, order and timing')


def test_right_to_left_text_is_kept():
    fn = load(lambda prompt, **kw: {'lines': [{'i': 0, 't': 'مرحبا'}, {'i': 1, 't': 'بالعالم'}]})
    words = [{'w': 'hello', 's': 0, 'e': 1}, {'w': 'world', 's': 1, 'e': 2}]
    out, ok, _ = fn(words, 'ar', 'en')
    assert ok
    assert [w['w'] for w in out] == ['مرحبا', 'بالعالم']
    print('ok right-to-left translation is kept')


def test_failure_falls_back_to_original():
    def boom(prompt, **kw):
        raise RuntimeError('model unavailable')
    fn = load(boom)
    words = [{'w': 'hello', 's': 0, 'e': 1}]
    out, ok, warn = fn(words, 'fr', 'en')
    assert not ok and warn
    assert out == words
    print('ok failure keeps the original text with a warning')


def test_no_changes_is_reported():
    fn = load(lambda prompt, **kw: {'lines': [{'i': 0, 't': 'hello'}]})
    words = [{'w': 'hello', 's': 0, 'e': 1}]
    out, ok, warn = fn(words, 'de', 'en')
    assert not ok and 'no changes' in warn.lower()
    assert out == words
    print('ok unchanged translation is reported, not silently accepted')


def test_animation_captions_use_translation():
    ns = {
        'normalize_lang_code': lambda v: str(v or '').strip().lower(),
        'language_label': lambda c: {'en': 'English', 'es': 'Spanish'}.get(str(c or ''), str(c or '')),
        'translate_segment_texts': lambda segs, target: ['Hola mundo' if s['t'] else '' for s in segs],
        'log': lambda *_: None,
    }
    exec(extract_func('_animation_translate_captions'), ns)
    fn = ns['_animation_translate_captions']
    storyboard = {'meta': {'language': 'en'}, 'scenes': [
        {'id': 's1', 'narration': 'Hello world'},
        {'id': 's2', 'narration': 'Second scene'},
    ]}
    out, info = fn(storyboard, {'captionLanguage': 'es'})
    assert info and info['translated'], info
    assert out['scenes'][0]['caption_text'] == 'Hola mundo'
    assert out['scenes'][0]['narration'] == 'Hello world', 'voice narration must not change'
    # Same language: nothing to do.
    _, same = fn({'meta': {'language': 'en'}, 'scenes': [{'narration': 'x'}]}, {'captionLanguage': 'en'})
    assert same is None
    # Failed translation is reported, never silently shown as translated.
    ns['translate_segment_texts'] = lambda segs, target: [s['t'] for s in segs]
    exec(extract_func('_animation_translate_captions'), ns)
    out2, info2 = ns['_animation_translate_captions']({'meta': {'language': 'en'}, 'scenes': [{'narration': 'Hello'}]}, {'captionLanguage': 'es'})
    assert info2 and not info2['translated'] and 'caption_text' not in out2['scenes'][0]
    print('ok animation captions translate without changing the voice')


if __name__ == '__main__':
    test_keeps_count_order_and_timing()
    test_right_to_left_text_is_kept()
    test_failure_falls_back_to_original()
    test_no_changes_is_reported()
    test_animation_captions_use_translation()
    print('ALL CAPTION TRANSLATION TESTS PASSED')

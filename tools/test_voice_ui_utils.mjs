import assert from 'node:assert/strict';
import { PREMADE_VOICES, mergeVoices, filterVoices, defaultPremadeForGender, fetchVoicesWithRetry, clearVoiceCache } from '../lib/voices.js';
import { normalizeNarrationForTts, parsePronunciations, parsePronunciationLines, pronunciationLines } from '../lib/narration.js';
import { getElevenModelCandidates, synthesizeElevenSpeech } from '../lib/elevenlabs.js';

// Built-in premade list is available immediately, with both genders.
assert(PREMADE_VOICES.length >= 20);
assert(PREMADE_VOICES.some((v) => v.gender === 'female'));
assert(PREMADE_VOICES.some((v) => v.gender === 'male'));
assert(defaultPremadeForGender('male').gender === 'male');
assert(defaultPremadeForGender('female').gender === 'female');

// Merge fetched voices (API result overrides built-in metadata and keeps preview URL).
const merged = mergeVoices([
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', gender: 'female', category: 'premade', preview_url: 'https://example.test/rachel.mp3' },
  { id: 'custom1', name: 'Custom Voice', gender: 'male', category: 'cloned', preview_url: '' },
]);
assert.equal(merged.find((v) => v.id === '21m00Tcm4TlvDq8ikWAM').preview_url, 'https://example.test/rachel.mp3');
assert(merged.find((v) => v.id === 'custom1'));
assert(merged.find((v) => v.id === 'pNInz6obpgDQGcFmaJgB'));

// All / Male / Female filters + search.
assert(filterVoices(merged, { gender: 'all' }).length > filterVoices(merged, { gender: 'male' }).length);
assert(filterVoices(merged, { gender: 'male' }).every((v) => v.gender === 'male'));
assert(filterVoices(merged, { gender: 'female' }).every((v) => v.gender === 'female'));
assert.deepEqual(filterVoices(merged, { gender: 'male', query: 'custom' }).map((v) => v.id), ['custom1']);

// Normalization + pronunciation list parity with pipeline.
const norm = normalizeNarrationForTts(
  'Dr. Smith paid $42.50 for 3 tickets on 2024-03-05 — 50% off & more.',
  'en',
  [{ term: 'Smith', say: 'Smyth' }],
);
assert(norm.includes('Doctor') && norm.includes('Smyth'));
assert(norm.includes('forty-two dollars') && norm.includes('fifty cents'));
assert(norm.includes('March fifth, twenty twenty-four'));
assert(norm.includes('fifty percent') && norm.includes(' and '));
assert(!/\d/.test(norm));
assert.equal(pronunciationLines(parsePronunciationLines('ElevenLabs = eleven labs\nNASA = N A S A')), 'ElevenLabs = eleven labs\nNASA = N A S A');
assert.equal(parsePronunciations('Foo = Bar')[0][0], 'Foo');
const normEs = normalizeNarrationForTts('El 50% de la gente & más', 'es', null);
assert(normEs.includes('por ciento') && normEs.includes(' y '));

// Client voice list: retry once on timeout, then return built-in premade voices + error.
clearVoiceCache();
let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  calls += 1;
  return new Promise((resolve, reject) => {
    if (opts?.signal) {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }
  });
};
const started = Date.now();
const res = await fetchVoicesWithRetry('test-token', { timeoutMs: 40, retries: 1, force: true });
globalThis.fetch = realFetch;
assert.equal(calls, 2, 'should retry once');
assert(Date.now() - started < 2000);
assert(res.voices.length >= PREMADE_VOICES.length);
assert(res.error && /timed out|8 seconds/i.test(res.error));

// ElevenLabs model selection: best available model on plan + language support.
let requestedModels = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/v1/models')) {
    return new Response(JSON.stringify([
      { model_id: 'eleven_v3', can_do_text_to_speech: true, languages: [{ language_id: 'en' }, { language_id: 'es' }] },
      { model_id: 'eleven_multilingual_v2', can_do_text_to_speech: true },
      { model_id: 'eleven_flash_v2_5', can_do_text_to_speech: true },
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/v1/user/subscription')) {
    return new Response(JSON.stringify({ tier: 'free', character_limit: 10000 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/v1/text-to-speech/')) {
    const body = JSON.parse(opts.body || '{}');
    requestedModels.push(body.model_id);
    assert(body.voice_settings, 'voice settings must be explicit/stable');
    assert(body.language_code === 'es', 'language code must be sent');
    return new Response(Buffer.from('audio-bytes'), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  }
  throw new Error('unexpected fetch ' + u);
};
const { candidates } = await getElevenModelCandidates('test-key-plan-a', 'es');
assert.deepEqual(candidates, ['eleven_v3', 'eleven_multilingual_v2', 'eleven_flash_v2_5']);
const out = await synthesizeElevenSpeech({ apiKey: 'test-key-plan-a', text: 'Hola', voiceId: 'v1', languageCode: 'es' });
assert.equal(out.model, 'eleven_v3');
assert.deepEqual(requestedModels, ['eleven_v3']);

// Plan rejects a model -> automatically fall back to the next available one.
requestedModels = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/v1/models')) {
    return new Response(JSON.stringify([
      { model_id: 'eleven_v4', can_do_text_to_speech: true },
      { model_id: 'eleven_multilingual_v2', can_do_text_to_speech: true },
    ]), { status: 200 });
  }
  if (u.includes('/v1/user/subscription')) return new Response(JSON.stringify({ tier: 'free' }), { status: 200 });
  if (u.includes('/v1/text-to-speech/')) {
    const body = JSON.parse(opts.body || '{}');
    requestedModels.push(body.model_id);
    if (body.model_id === 'eleven_v4') {
      return new Response(JSON.stringify({ detail: 'Model not available on your plan' }), { status: 402 });
    }
    return new Response(Buffer.from('audio-bytes'), { status: 200 });
  }
  throw new Error('unexpected fetch ' + u);
};
const out2 = await synthesizeElevenSpeech({ apiKey: 'test-key-plan-b', text: 'Hello', voiceId: 'v1', languageCode: 'en' });
assert.equal(out2.model, 'eleven_multilingual_v2');
assert.deepEqual(requestedModels, ['eleven_v4', 'eleven_multilingual_v2']);

globalThis.fetch = realFetch;
console.log('ALL VOICE/UI UTILITY TESTS PASSED');

// SINGLE SOURCE OF TRUTH for the Animation Studio vocabulary.
//
// The AI prompt (lib/animationPrompt.mjs), the zod validator
// (lib/animationSchema.mjs), the rig/world components and the editor UI all
// import this one file. The AI never writes code: it can only return ids from
// these fixed lists. Anything unknown is replaced with a safe default by the
// sanitizers at the bottom of this file.
//
// All characters, props and backgrounds are original ClipFlix designs.

export const ANIMATION_STYLES = ['stickman', 'cartoon', '3d'];
export const ANIMATION_STYLE_LABELS = {stickman: 'Stickman', cartoon: 'Cartoon', '3d': '3D (beta)'};

export const ANIMATION_FORMATS = ['9:16', '16:9', '1:1'];
export const ANIMATION_FORMAT_SIZES = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '3d:9:16': [720, 1280],
};
export const ANIMATION_LENGTHS = [30, 60, 90, 180];
export const ANIMATION_MAX_SECONDS = 180;
export const ANIMATION_3D_MAX_SECONDS = 60;

export const ANIMATION_THEMES = [
  {id: 'light', label: 'Light', bg: '#f6f4ef', ink: '#17161b', mute: '#6b6873', accents: ['#ff5d5d', '#2f80ed', '#27ae60']},
  {id: 'dark', label: 'Dark', bg: '#14131a', ink: '#f4f2ff', mute: '#a09cae', accents: ['#ffd166', '#5ee0c8', '#ff6ec7']},
  {id: 'paper', label: 'Paper', bg: '#fbf8ef', ink: '#2a251c', mute: '#7a7160', accents: ['#c0392b', '#2c6e8f', '#8a6d3b']},
];
export const ANIMATION_ACCENT_COLORS = [
  '#ff5d5d', '#ff9f1c', '#ffd166', '#27ae60', '#5ee0c8',
  '#2f80ed', '#7b61ff', '#ff6ec7', '#8d6e63', '#ffffff',
];
export const MAX_ACCENT_COLORS = 3;

export const CAPTION_STYLE_IDS = ['pop', 'karaoke', 'box', 'typewriter', 'bounce'];
export const CAPTION_SIZE_IDS = ['small', 'medium', 'large', 'xl'];
export const CAPTION_POSITION_IDS = ['top', 'upper', 'middle', 'lower', 'bottom'];

// ------------------------------ poses -------------------------------------
// 20 poses. Joint angles live in lib/rig.mjs so the vocabulary stays portable.
export const POSES = [
  {id: 'idle', label: 'Idle'},
  {id: 'talk', label: 'Talk'},
  {id: 'point', label: 'Point'},
  {id: 'wave', label: 'Wave'},
  {id: 'think', label: 'Think'},
  {id: 'shrug', label: 'Shrug'},
  {id: 'celebrate', label: 'Celebrate'},
  {id: 'sit', label: 'Sit'},
  {id: 'walk', label: 'Walk'},
  {id: 'run', label: 'Run'},
  {id: 'jump', label: 'Jump'},
  {id: 'fall', label: 'Fall'},
  {id: 'surprised', label: 'Surprised'},
  {id: 'sad', label: 'Sad'},
  {id: 'angry', label: 'Angry'},
  {id: 'lift', label: 'Lift'},
  {id: 'throw', label: 'Throw'},
  {id: 'hands_up', label: 'Hands up'},
  {id: 'bow', label: 'Bow'},
  {id: 'facepalm', label: 'Facepalm'},
];

// ----------------------------- emotions -----------------------------------
export const EMOTIONS = [
  {id: 'neutral', label: 'Neutral'},
  {id: 'happy', label: 'Happy'},
  {id: 'sad', label: 'Sad'},
  {id: 'angry', label: 'Angry'},
  {id: 'surprised', label: 'Surprised'},
  {id: 'thinking', label: 'Thinking'},
  {id: 'scared', label: 'Scared'},
  {id: 'excited', label: 'Excited'},
];

// ---------------------------- backgrounds ---------------------------------
export const BACKGROUNDS = [
  {id: 'whiteboard', label: 'Whiteboard', kind: 'interior'},
  {id: 'room', label: 'Room', kind: 'interior'},
  {id: 'office', label: 'Office', kind: 'interior'},
  {id: 'street', label: 'Street', kind: 'exterior'},
  {id: 'city_skyline', label: 'City skyline', kind: 'exterior'},
  {id: 'forest', label: 'Forest', kind: 'exterior'},
  {id: 'space', label: 'Space', kind: 'exterior'},
  {id: 'stage', label: 'Stage', kind: 'interior'},
  {id: 'classroom', label: 'Classroom', kind: 'interior'},
  {id: 'kitchen', label: 'Kitchen', kind: 'interior'},
  {id: 'desert', label: 'Desert', kind: 'exterior'},
  {id: 'abstract_gradient', label: 'Abstract gradient', kind: 'abstract'},
];

// ------------------------------- props ------------------------------------
// 40 original SVG props. `draw` ids are implemented in remotion/animation/Props.tsx.
export const PROPS = [
  {id: 'book', label: 'Book', category: 'object'},
  {id: 'pencil', label: 'Pencil', category: 'object'},
  {id: 'laptop', label: 'Laptop', category: 'device'},
  {id: 'phone', label: 'Phone', category: 'device'},
  {id: 'coffee', label: 'Coffee cup', category: 'object'},
  {id: 'lightbulb', label: 'Lightbulb', category: 'symbol'},
  {id: 'chart', label: 'Chart board', category: 'symbol'},
  {id: 'arrow', label: 'Arrow', category: 'symbol'},
  {id: 'star', label: 'Star', category: 'symbol'},
  {id: 'heart', label: 'Heart', category: 'symbol'},
  {id: 'gear', label: 'Gear', category: 'symbol'},
  {id: 'clock', label: 'Clock', category: 'object'},
  {id: 'coin', label: 'Coin', category: 'object'},
  {id: 'key', label: 'Key', category: 'object'},
  {id: 'magnifier', label: 'Magnifier', category: 'object'},
  {id: 'globe', label: 'Globe', category: 'object'},
  {id: 'rocket', label: 'Rocket', category: 'object'},
  {id: 'cloud', label: 'Cloud', category: 'nature'},
  {id: 'sun', label: 'Sun', category: 'nature'},
  {id: 'moon', label: 'Moon', category: 'nature'},
  {id: 'tree', label: 'Tree', category: 'nature'},
  {id: 'house', label: 'House', category: 'object'},
  {id: 'car', label: 'Car', category: 'object'},
  {id: 'ball', label: 'Ball', category: 'object'},
  {id: 'trophy', label: 'Trophy', category: 'object'},
  {id: 'target', label: 'Target', category: 'symbol'},
  {id: 'flag', label: 'Flag', category: 'object'},
  {id: 'box', label: 'Box', category: 'object'},
  {id: 'folder', label: 'Folder', category: 'object'},
  {id: 'document', label: 'Document', category: 'object'},
  {id: 'mic', label: 'Microphone', category: 'device'},
  {id: 'camera', label: 'Camera', category: 'device'},
  {id: 'wrench', label: 'Wrench', category: 'tool'},
  {id: 'flask', label: 'Flask', category: 'tool'},
  {id: 'dna', label: 'DNA', category: 'symbol'},
  {id: 'atom', label: 'Atom', category: 'symbol'},
  {id: 'brain', label: 'Brain', category: 'symbol'},
  {id: 'eye', label: 'Eye', category: 'symbol'},
  {id: 'hand', label: 'Hand', category: 'symbol'},
  {id: 'speech_bubble', label: 'Speech bubble', category: 'symbol'},
];

// ---------------------------- camera moves --------------------------------
export const CAMERA_MOVES = [
  {id: 'static', label: 'Static'},
  {id: 'zoom_in', label: 'Zoom in'},
  {id: 'zoom_out', label: 'Zoom out'},
  {id: 'pan_left', label: 'Pan left'},
  {id: 'pan_right', label: 'Pan right'},
  {id: 'follow', label: 'Follow character'},
  {id: 'shake', label: 'Shake'},
  {id: 'tilt', label: 'Tilt'},
];

// ----------------------------- transitions --------------------------------
export const TRANSITIONS = [
  {id: 'cut', label: 'Cut'},
  {id: 'fade', label: 'Fade'},
  {id: 'wipe', label: 'Wipe'},
  {id: 'push', label: 'Push'},
  {id: 'iris', label: 'Iris'},
  {id: 'slide', label: 'Slide'},
  {id: 'zoom_through', label: 'Zoom through'},
  {id: 'glitch', label: 'Glitch'},
];

// --------------------------- sound effects --------------------------------
// Synthesized procedurally in pipeline/pipeline.py. No downloaded audio.
export const SFX = [
  {id: 'pop', label: 'Pop'},
  {id: 'click', label: 'Click'},
  {id: 'whoosh', label: 'Whoosh'},
  {id: 'ding', label: 'Ding'},
  {id: 'impact', label: 'Impact'},
  {id: 'success', label: 'Success'},
  {id: 'error', label: 'Error'},
  {id: 'typewriter', label: 'Typewriter'},
  {id: 'swoosh', label: 'Swoosh'},
  {id: 'rise', label: 'Rise'},
  {id: 'coin', label: 'Coin'},
  {id: 'boing', label: 'Boing'},
];

export const CHART_TYPES = ['bar', 'line', 'pie', 'counter'];
export const TEXT_ANIMATIONS = ['word', 'pop', 'typewriter'];
export const CALLOUT_TYPES = ['arrow', 'highlight', 'circle'];

// --------------------------- character presets ----------------------------
// Colors reference PALETTE ids so the AI can only pick fixed values.
export const PALETTE = [
  {id: 'ink', hex: '#22212b'},
  {id: 'cream', hex: '#f6f1e7'},
  {id: 'coral', hex: '#ff6b6b'},
  {id: 'amber', hex: '#ffb703'},
  {id: 'mint', hex: '#48cae4'},
  {id: 'leaf', hex: '#38b000'},
  {id: 'violet', hex: '#7b61ff'},
  {id: 'magenta', hex: '#f15bb5'},
  {id: 'slate', hex: '#495057'},
  {id: 'sand', hex: '#e9c46a'},
  {id: 'sky', hex: '#90e0ef'},
  {id: 'plum', hex: '#5f0f40'},
];
export const OUTFITS = ['none', 'tee', 'hoodie', 'blazer', 'overalls', 'dress', 'labcoat', 'apron'];
export const HAIR_STYLES = ['none', 'short', 'spiky', 'bun', 'long', 'curly', 'ponytail', 'mohawk'];
export const HATS = ['none', 'cap', 'beanie', 'wizard', 'helmet', 'headband', 'crown', 'glasses'];

const stickman = (id, name, color, accent) => ({id, name, kind: 'stickman', color, accent, outfit: 'none', hair: 'none', hat: 'none'});
const cartoon = (id, name, color, accent, outfit, hair, hat) => ({id, name, kind: 'cartoon', color, accent, outfit, hair, hat});

export const STICKMAN_CHARACTERS = [
  stickman('pip', 'Pip', 'ink', 'coral'),
  stickman('bolt', 'Bolt', 'ink', 'amber'),
  stickman('juno', 'Juno', 'ink', 'mint'),
  stickman('moss', 'Moss', 'ink', 'leaf'),
  stickman('vex', 'Vex', 'ink', 'violet'),
  stickman('lumi', 'Lumi', 'ink', 'magenta'),
  stickman('echo', 'Echo', 'slate', 'sky'),
  stickman('nori', 'Nori', 'ink', 'sand'),
  stickman('zap', 'Zap', 'ink', 'amber'),
  stickman('kiki', 'Kiki', 'ink', 'magenta'),
  stickman('roo', 'Roo', 'ink', 'mint'),
  stickman('ash', 'Ash', 'slate', 'coral'),
  stickman('wisp', 'Wisp', 'ink', 'sky'),
  stickman('dot', 'Dot', 'ink', 'violet'),
];

export const CARTOON_CHARACTERS = [
  cartoon('maple', 'Maple', 'coral', 'cream', 'tee', 'short', 'none'),
  cartoon('bramble', 'Bramble', 'leaf', 'cream', 'hoodie', 'curly', 'beanie'),
  cartoon('cosmo', 'Cosmo', 'violet', 'amber', 'blazer', 'spiky', 'glasses'),
  cartoon('pebble', 'Pebble', 'slate', 'sky', 'overalls', 'bun', 'cap'),
  cartoon('sunny', 'Sunny', 'amber', 'coral', 'dress', 'long', 'headband'),
  cartoon('frost', 'Frost', 'mint', 'violet', 'labcoat', 'ponytail', 'none'),
  cartoon('pepper', 'Pepper', 'magenta', 'cream', 'apron', 'mohawk', 'none'),
  cartoon('oak', 'Oak', 'sand', 'plum', 'hoodie', 'short', 'wizard'),
];

export const CHARACTERS = [...STICKMAN_CHARACTERS, ...CARTOON_CHARACTERS];

// ----------------------------- helper lists -------------------------------
export const listIds = (list) => list.map((x) => (typeof x === 'string' ? x : x.id));

export const POSE_IDS = listIds(POSES);
export const EMOTION_IDS = listIds(EMOTIONS);
export const BACKGROUND_IDS = listIds(BACKGROUNDS);
export const PROP_IDS = listIds(PROPS);
export const CAMERA_MOVE_IDS = listIds(CAMERA_MOVES);
export const TRANSITION_IDS = listIds(TRANSITIONS);
export const SFX_IDS = listIds(SFX);
export const CHARACTER_IDS = listIds(CHARACTERS);
export const STICKMAN_IDS = listIds(STICKMAN_CHARACTERS);
export const CARTOON_IDS = listIds(CARTOON_CHARACTERS);
export const PALETTE_IDS = listIds(PALETTE);
export const OUTFIT_IDS = OUTFITS;
export const HAIR_IDS = HAIR_STYLES;
export const HAT_IDS = HATS;

export const characterById = (id) => CHARACTERS.find((c) => c.id === id) || null;
export const hexFor = (id, fallback = '#22212b') => (PALETTE.find((p) => p.id === id) || {}).hex || fallback;

// Pick a known id, case-insensitively, or a fallback. Never throws.
export function pickId(value, allowed, fallback) {
  const raw = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return fallback;
  const hit = allowed.find((a) => String(a).toLowerCase() === raw);
  return hit ?? fallback;
}

export function pickCharacter(value, style = 'stickman') {
  const pool = style === 'cartoon' ? CARTOON_CHARACTERS : STICKMAN_CHARACTERS;
  const allowed = listIds(pool);
  const hit = pickId(value, allowed, '');
  return hit || allowed[0];
}

// Keep only known ids, de-duplicate, cap the list.
export function pickIdList(value, allowed, {max = 6, fallback = []} = {}) {
  const raw = Array.isArray(value) ? value : (value == null ? [] : [value]);
  const out = [];
  for (const item of raw) {
    const id = pickId(item, allowed, '');
    if (id && !out.includes(id)) out.push(id);
    if (out.length >= max) break;
  }
  return out.length ? out : [...fallback].slice(0, max);
}

// Deterministic 32-bit seed from a string (used for blink/breath variation).
export function seedFrom(value) {
  let n = 7;
  for (const ch of String(value ?? 'animation')) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return n;
}

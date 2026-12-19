// Builds the Animation Studio storyboard prompt from the ONE vocabulary file.
// The model is only allowed to return ids from these lists; the zod repair in
// lib/animationSchema.mjs never trusts the answer.

import {
  POSES, EMOTIONS, BACKGROUNDS, PROPS, CAMERA_MOVES, TRANSITIONS, SFX,
  CHART_TYPES, TEXT_ANIMATIONS, CALLOUT_TYPES, CHARACTERS, ANIMATION_STYLES,
  ANIMATION_STYLE_LABELS, HAND_DRAWN_TYPES, OVERVIEW_TYPES, WORLD_REGIONS,
  STICKERS, BUBBLE_TYPES, NARRATOR_STYLES, EVIDENCE_TYPES, CHAPTER_DESIGNS,
  CROWD_MOODS, CROWD_STYLES, MUSIC_MOODS, BEAT_KINDS,
} from '../remotion/animation/vocab.mjs';

const ids = (list) => list.map((x) => x.id).join(', ');

export const ANIMATION_SYSTEM_PROMPT = [
  'You are a storyboard director for an original 2D drawn animation studio.',
  'You only plan scenes. You never write code, HTML, CSS or SVG.',
  'Reply with ONLY valid JSON, no markdown fences, no commentary.',
  'Use only the exact ids from the allowed lists. Never invent ids.',
  'All characters and props must be original ClipFlix designs: no copyrighted characters, no real people, no brands, no third-party assets.',
].join(' ');

export function animationJsonShape() {
  return {
    version: 1,
    title: 'Short title',
    style: 'stickman',
    format: '9:16',
    targetSeconds: 60,
    language: 'en',
    style_guide: {palette: 'warm cream, coral accent', mood: 'curious and upbeat', line: 'clean rounded lines', typography: 'bold friendly sans'},
    scenes: [{
      id: 's1',
      narration: 'One or two short spoken sentences.',
      background: 'whiteboard',
      characters: [{
        character: 'pip',
        pose: 'talk',
        emotion: 'happy',
        actions: [
          {pose: 'point', emotion: 'excited', at: {type: 'word', seconds: 0, wordIndex: 3}, duration: 0.9, prop: 'lightbulb', moveTo: {x: 0.35, y: 0.8}},
        ],
      }],
      props: ['book'],
      camera: 'zoom_in',
      text: [{text: 'Short overlay', style: 'pop', atWord: 0}],
      chart: {type: 'bar', title: 'Only if the user gave real numbers', values: [{label: 'A', value: 10}]},
      callouts: [{type: 'arrow', x: 0.5, y: 0.5, label: ''}],
      handDrawn: [{type: 'underline', text: '', x: 0.5, y: 0.55}],
      overview: {type: 'timeline', region: 'europe', title: '', events: [{label: '1914', at: 0}, {label: '1918', at: 4}]},
      stickers: [{id: 'star', x: 0.8, y: 0.3, attachTo: '', at: 0.5, duration: 2}],
      bubbles: [{type: 'speech', character: 'pip', text: 'Short quoted words.', style: 'bar'}],
      evidence: [{type: 'newspaper', title: 'Headline', lines: ['First line', 'Second line']}],
      chapter: {number: 1, title: 'Chapter title', subtitle: 'Optional subtitle', design: 'bold', progress: true},
      lowerThird: {name: 'Name', place: 'Place'},
      crowd: {count: 8, mood: 'cheer', style: 'stickman'},
      beats: [{at: 6, kind: 'camera', value: 'zoom_in'}],
      holdSeconds: 0,
      transition: 'fade',
      sfx: ['pop'],
      mood: 'curious',
    }],
    music: {enabled: true, mood: 'calm', volume: 0.22},
  };
}

export function buildAnimationPrompt({
  inputText = '',
  style = 'stickman',
  format = '9:16',
  targetSeconds = 60,
  language = 'en',
  tone = '',
  instruction = '',
}) {
  const sec = Math.max(10, Math.min(180, Number(targetSeconds) || 60));
  const words = Math.round(sec * 2.5);
  const styleId = ANIMATION_STYLES.includes(style) ? style : 'stickman';
  const characterPool = CHARACTERS.filter((c) => (styleId === 'cartoon' ? c.kind === 'cartoon' : c.kind === 'stickman'));
  return `Plan a ${sec}-second original 2D animated ${styleId === 'cartoon' ? 'cartoon' : 'stickman'} video.

TARGET
- Length: about ${sec} seconds of narration, about ${words} spoken words total (2.5 words per second).
- Format: ${format}.
- Style: ${ANIMATION_STYLE_LABELS[styleId] || styleId}.
- Language for the narration: ${language}.
- Tone: ${tone || 'clear, warm and engaging'}.
- 5 to 20 scenes. Each scene is one background with 1 to 3 characters.
- Narration must be natural spoken language, one or two short sentences per scene.
${instruction ? `- Extra instruction from the user: ${String(instruction).slice(0, 600)}` : ''}

HARD RULES
- Explain or tell a story. Be accurate: never invent statistics, names, dates or quotes.
- Only use a chart when the user supplied the numbers in the source text. Copy those exact numbers.
- Original characters only. Never describe a copyrighted character or a real person.
- Keep every character, prop and background inside the allowed ids.
- Pick each scene's background by the TOPIC and the scene's meaning, using the tags above. Never use a kitchen for a technology or video-games topic; use abstract_gradient or whiteboard when nothing fits.

ALLOWED IDS
- styles: ${ids(ANIMATION_STYLES).replace(/3d,?/, '')}
- characters (${styleId}): ${characterPool.map((c) => c.id).join(', ')}
- poses: ${ids(POSES)}
- emotions: ${ids(EMOTIONS)}
- backgrounds: ${BACKGROUNDS.map((b) => `${b.id} (${b.meaning}; tags: ${(b.tags || []).join('/')})`).join('; ')}
- props: ${ids(PROPS)}
- camera: ${ids(CAMERA_MOVES)}
- transitions: ${ids(TRANSITIONS)}
- sound effects: ${ids(SFX)}
- chart types: ${CHART_TYPES.join(', ')}
- text animations: ${TEXT_ANIMATIONS.join(', ')}
- callout types: ${CALLOUT_TYPES.join(', ')}
- hand drawn: ${ids(HAND_DRAWN_TYPES)}
- overview: ${ids(OVERVIEW_TYPES)}
- world regions: ${ids(WORLD_REGIONS)}
- stickers: ${ids(STICKERS)}
- bubbles: ${ids(BUBBLE_TYPES)} (narrator styles: ${ids(NARRATOR_STYLES)})
- evidence cards: ${ids(EVIDENCE_TYPES)}
- chapter designs: ${ids(CHAPTER_DESIGNS)}
- crowd moods: ${ids(CROWD_MOODS)} (crowd styles: ${ids(CROWD_STYLES)})
- music moods: ${ids(MUSIC_MOODS)}
- beat kinds: ${ids(BEAT_KINDS)}

TIMING
- An action's "at" is either {"type":"scene","seconds":1.2} (relative to the scene start) or {"type":"word","index":0,"wordIndex":4} (cued to a word of the narration, 0-based).
- "duration" is 0.2 to 4 seconds.
- "moveTo" is optional: x and y from 0 to 1 on the canvas (y 0 is top).
- Keep 3 or fewer actions per character and 6 or fewer props per scene.

LONG-FORM PACING (documentary and storytelling)
- The first scene is the hook: 8 to 15 seconds. Make it a strong opening, not a slow intro.
- Any scene longer than 6 seconds needs a new visual beat at least every 6 seconds: a camera move, a sticker, a text change or a new prop.
- Put those beats in "beats": [{"at": 6, "kind": "camera", "value": "zoom_in"}, {"at": 12, "kind": "sticker", "value": "lightbulb"}]. "kind" is one of the beat kinds above and "value" must be an id of that kind (camera move, sticker or prop).
- A validator inserts safe default beats and pads a short hook, but plan them yourself so the pacing feels intentional.
- "holdSeconds" (0 to 20) can hold a drawing on screen a little longer; use it sparingly.

SOURCE / TOPIC
${String(inputText || '').slice(0, 12000)}

Return ONLY JSON with this exact shape (replace the example values):
${JSON.stringify(animationJsonShape(), null, 2)}`;
}

// A one minute demo storyboard for Visual pack v2. It uses every new element
// (hand-drawn marks, overview shots, stickers, bubbles, evidence cards, chapter
// cards, lower thirds and crowds) so /dev/gallery and the free Player preview
// can show the whole pack without spending a single render credit.

import {safeAnimationPlan} from './animationSchema.mjs';

const scene = (i, over) => ({
  id: `d${i + 1}`,
  narration: '',
  background: 'whiteboard',
  characters: [{character: 'pip', pose: 'talk', emotion: 'happy', actions: []}],
  props: [],
  camera: 'static',
  text: [],
  chart: null,
  callouts: [],
  handDrawn: [],
  overview: null,
  stickers: [],
  bubbles: [],
  evidence: [],
  chapter: null,
  lowerThird: null,
  crowd: null,
  beats: [],
  holdSeconds: 0,
  transition: 'fade',
  sfx: [],
  mood: 'curious',
  ...over,
});

const RAW = {
  version: 1,
  title: 'Visual pack v2 · one minute demo',
  style: 'stickman',
  format: '9:16',
  targetSeconds: 60,
  language: 'en',
  style_guide: {palette: 'paper cream, coral, ink', mood: 'documentary and curious', line: 'hand drawn wobble', typography: 'bold friendly sans'},
  music: {enabled: true, mood: 'epic', volume: 0.18},
  scenes: [
    scene(0, {
      narration: 'Every story begins with a single line, and a question worth following to the end.',
      background: 'whiteboard', camera: 'zoom_in', transition: 'fade', sfx: ['pop'],
      characters: [{character: 'pip', pose: 'point', emotion: 'excited', actions: []}],
      handDrawn: [
        {type: 'text', text: 'Once upon a line...', x: 0.5, y: 0.36},
        {type: 'underline', text: '', x: 0.5, y: 0.42},
      ],
      chapter: {number: 1, title: 'A World Drawn by Hand', subtitle: 'A visual pack v2 demo', design: 'bold', progress: true},
      crowd: {count: 3, mood: 'stand', style: 'stickman'},
      stickers: [{id: 'star', x: 0.84, y: 0.2, attachTo: '', at: 1.2, duration: 3}],
      beats: [{at: 6, kind: 'camera', value: 'pan_right'}],
    }),
    scene(1, {
      narration: 'On a map of the world, one small country can hold a very large idea.',
      background: 'whiteboard', camera: 'pan_right', transition: 'wipe', sfx: ['whoosh'],
      characters: [{character: 'juno', pose: 'think', emotion: 'thinking', actions: []}],
      overview: {type: 'country_highlight', region: 'africa', title: '', events: []},
      handDrawn: [{type: 'arrow', text: '', x: 0.5, y: 0.5}],
      bubbles: [{type: 'speech', character: 'juno', text: 'Right here.', style: 'bar'}],
      stickers: [
        {id: 'warning', x: 0.16, y: 0.24, attachTo: '', at: 1.5, duration: 2.5},
        {id: 'cross', x: 0.86, y: 0.3, attachTo: '', at: 3, duration: 2},
      ],
    }),
    scene(2, {
      narration: 'A timeline turns scattered dates into a path you can actually see.',
      background: 'paper', camera: 'tilt', transition: 'push', sfx: ['click'],
      characters: [{character: 'bolt', pose: 'walk', emotion: 'neutral', actions: []}],
      overview: {type: 'timeline', region: 'europe', title: 'How we got here', events: [{label: '1914', at: 0}, {label: '1945', at: 31}, {label: '1989', at: 75}, {label: 'Today', at: 100}]},
      evidence: [{type: 'newspaper', title: 'The day everything changed', lines: ['A quiet morning, then the news', 'The city looked up from its coffee']}],
      stickers: [{id: 'clock', x: 0.14, y: 0.2, attachTo: '', at: 1, duration: 4}],
    }),
    scene(3, {
      narration: 'So we zoom from the wide view into the quiet room where it happened, and we look closer.',
      background: 'office', camera: 'zoom_in', transition: 'zoom_through', sfx: ['swoosh'],
      characters: [{character: 'moss', pose: 'sit', emotion: 'thinking', actions: []}],
      overview: {type: 'zoom_into_scene', region: 'asia'},
      crowd: {count: 12, mood: 'walk', style: 'stickman'},
      bubbles: [{type: 'thought', character: 'moss', text: 'What really happened here?', style: 'card'}],
      stickers: [{id: 'question', x: 0.82, y: 0.18, attachTo: '', at: 0.8, duration: 3.4}],
    }),
    scene(4, {
      narration: 'The document is real, and the important line is highlighted for us.',
      background: 'office', camera: 'static', transition: 'fade', sfx: ['ding'],
      characters: [{character: 'echo', pose: 'point', emotion: 'surprised', actions: []}],
      handDrawn: [{type: 'circle', text: '', x: 0.4, y: 0.46}],
      evidence: [{type: 'document', title: 'Field report', lines: ['The bridge opened in March', 'Two hundred people crossed it', 'Nobody was hurt']}],
      bubbles: [{type: 'narrator', character: '', text: 'The record was hiding in plain sight.', style: 'card'}],
      stickers: [{id: 'exclamation', x: 0.84, y: 0.22, attachTo: '', at: 0.6, duration: 3}],
    }),
    scene(5, {
      narration: 'A sticky note beside an old photograph remembers the person and the place.',
      background: 'classroom', camera: 'pan_left', transition: 'slide', sfx: ['pop'],
      characters: [{character: 'lumi', pose: 'wave', emotion: 'happy', actions: []}],
      handDrawn: [{type: 'box', text: '', x: 0.5, y: 0.5}],
      evidence: [
        {type: 'sticky_note', title: 'Ask her about', lines: ['the harbour, 1962', 'the blue coat']},
        {type: 'photo_frame', title: 'Harbour, 1962', lines: []},
      ],
      lowerThird: {name: 'Mira Sol', place: 'Harbour archive'},
      stickers: [{id: 'heart', x: 0.82, y: 0.26, attachTo: 'lumi', at: 1.2, duration: 3}],
    }),
    scene(6, {
      narration: 'Letters and posters pile up, the way evidence does in a long investigation.',
      background: 'street', camera: 'pan_right', transition: 'wipe', sfx: ['whoosh'],
      characters: [{character: 'cosmo', pose: 'lift', emotion: 'excited', actions: []}],
      evidence: [
        {type: 'letter', title: 'Dear editor,', lines: ['We saw it ourselves', 'Please print the truth']},
        {type: 'poster', title: 'The Big Story', lines: ['A documentary in one minute']},
      ],
      chapter: {number: 2, title: 'The Paper Trail', subtitle: '', design: 'badge', progress: false},
      crowd: {count: 20, mood: 'react', style: 'cartoon'},
      stickers: [{id: 'money', x: 0.16, y: 0.22, attachTo: '', at: 1.4, duration: 3.2}],
    }),
    scene(7, {
      narration: 'When the crowd finally cheers, the whole story feels like it has landed.',
      background: 'stage', camera: 'follow', transition: 'iris', sfx: ['success'],
      characters: [{character: 'kiki', pose: 'celebrate', emotion: 'excited', actions: []}],
      chapter: {number: 3, title: 'The Turn', subtitle: 'Everything clicks', design: 'underline', progress: true},
      crowd: {count: 30, mood: 'cheer', style: 'stickman'},
      bubbles: [{type: 'narrator', character: '', text: 'And the room understood.', style: 'tape'}],
      stickers: [{id: 'tick', x: 0.84, y: 0.2, attachTo: '', at: 0.8, duration: 3.5}],
    }),
    scene(8, {
      narration: 'But a locked box and a clock remind us that some answers take time.',
      background: 'abstract_gradient', camera: 'shake', transition: 'glitch', sfx: ['impact'],
      characters: [{character: 'vex', pose: 'shrug', emotion: 'surprised', actions: []}],
      overview: {type: 'timeline', region: 'south_america', title: '', events: [{label: 'Now', at: 0}, {label: 'Soon', at: 6}, {label: 'Later', at: 12}]},
      handDrawn: [{type: 'line', text: '', x: 0.5, y: 0.6}],
      crowd: {count: 8, mood: 'stand', style: 'cartoon'},
      stickers: [
        {id: 'lock', x: 0.2, y: 0.22, attachTo: '', at: 0.6, duration: 3},
        {id: 'fire', x: 0.8, y: 0.24, attachTo: '', at: 1.8, duration: 2.6},
      ],
    }),
    scene(9, {
      narration: 'And the map opens again, ready for the next chapter of the story, and the one after that.',
      background: 'whiteboard', camera: 'zoom_out', transition: 'fade', sfx: ['rise'],
      characters: [{character: 'pip', pose: 'hands_up', emotion: 'happy', actions: []}],
      chapter: {number: 4, title: 'Again, From the Top', subtitle: '', design: 'minimal', progress: false},
      overview: {type: 'world_map', region: 'oceania', title: '', events: []},
      handDrawn: [{type: 'text', text: 'The end?', x: 0.5, y: 0.34}],
      lowerThird: {name: 'ClipFlix Animation Studio', place: 'Visual pack v2'},
      bubbles: [{type: 'narrator', character: '', text: 'Made with original vector art.', style: 'bar'}],
      stickers: [{id: 'lightbulb', x: 0.82, y: 0.2, attachTo: '', at: 1, duration: 3}],
    }),
  ],
};

export const DEMO_SOURCE_TEXT = RAW.scenes.map((s) => s.narration).join(' ');
export const DEMO_ANIMATION_PLAN = safeAnimationPlan(RAW, {sourceText: DEMO_SOURCE_TEXT, targetSeconds: 60}).plan;
export const DEMO_ANIMATION_RAW = RAW;

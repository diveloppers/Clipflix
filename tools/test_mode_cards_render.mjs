#!/usr/bin/env node
// Render test for the six New project cards. It compiles app/page.js with
// Next's bundled Babel and server-renders each opened card, so a client-side
// render crash (like the undefined needsRights reference) fails here.
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const babel = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/core.js'));
const presetEnv = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/preset-env.js'));
const presetReact = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/preset-react.js'));
const React = require(path.join(ROOT, 'node_modules/react'));
const { renderToString } = require(path.join(ROOT, 'node_modules/react-dom/server'));

const sourcePath = path.join(ROOT, 'app/page.js');
let source = fs.readFileSync(sourcePath, 'utf8');
source += '\nexports.__VideoModeCard = VideoModeCard;\nexports.__IdeaVideoCard = IdeaVideoCard;\n';
const transformed = babel.transformSync(source, {
  filename: sourcePath,
  presets: [
    [presetEnv, { targets: { node: 'current' }, modules: 'commonjs' }],
    [presetReact, { runtime: 'automatic' }],
  ],
  babelrc: false,
  configFile: false,
}).code;

const originalLoad = Module._load;
const stub = (name) => ({
  default: function MockLink({ children, ...props }) { return React.createElement('a', props, children); },
  __esModule: true,
});
Module._load = function (request, parent, isMain) {
  if (request === 'next/link') return stub('next/link');
  if (request === '../lib/supabase' || request.endsWith('/lib/supabase')) return { supabase: {} };
  if (request === '../lib/theme' || request.endsWith('/lib/theme')) return {
    THEMES: [], DEFAULT_THEME: 'orange', getStoredTheme: () => 'orange', applyTheme: () => 'orange', THEME_KEY: 'clipflix-theme',
  };
  if (request === './components/VoicePicker') return { VoicePickerSheet: () => null };
  if (request === './components/CaptionPreview') return {
    CaptionFontPreviewBlock: () => React.createElement('div', null, 'preview'),
    CaptionPreview: () => React.createElement('div', null, 'preview'),
  };
  if (request === './components/RemotionOptions' || request.endsWith('/components/RemotionOptions')) {
    const fn = function RemotionOptionsMock() { return React.createElement('div', null, 'render-options'); };
    fn.remotionEstimateText = () => '~1 min';
    return { __esModule: true, default: fn, remotionEstimateText: () => '~1 min' };
  }
  if (request === '../lib/captionFonts' || request.endsWith('/lib/captionFonts')) return {
    CAPTION_FONT_OPTIONS: [['anton', 'Anton']], normalizeCaptionFont: (v) => v || 'anton',
  };
  if (request === '../lib/voices' || request.endsWith('/lib/voices')) return {
    PREMADE_VOICES: [], mergeVoices: () => [], getCachedVoiceList: () => null,
    fetchVoicesWithRetry: async () => ({ voices: [] }), normalizeGender: () => '',
  };
  if (request === './components/ConfirmSheet') return {
    ConfirmSheet: () => null, default: () => null,
  };
  if (request === './components/StorageMeter') return {
    StorageMeter: () => null, default: () => null,
  };
  if (request === './components/AnimationStudio') return {
    __esModule: true, default: () => React.createElement('div', null, 'animation-card'),
  };
  if (request === './components/AppShell') return {
    AppShell: ({ children, topRight }) => React.createElement('div', null, topRight, children),
  };
  if (request === './components/ui') return {
    PageHeader: () => null, StatCard: () => null, SectionHead: () => null, DemoTag: () => null,
    ProgressBar: () => null,
  };
  if (request === '../lib/storage' || request.endsWith('/lib/storage')) return {
    getStorageUsage: async () => null, uploadSourceParts: async () => ({ parts: [] }),
    SOURCE_PART_BYTES: 32 * 1024 * 1024, STORAGE_LIMIT_BYTES: 1024 * 1024 * 1024, STORAGE_WARN_BYTES: 800 * 1024 * 1024,
  };
  if (request === '../lib/back' || request.endsWith('/lib/back')) return {
    useBackLayer: () => {}, backOne: (fn) => fn(), pushSameLayerState: () => {},
  };
  return originalLoad.call(this, request, parent, isMain);
};

const mod = new Module(sourcePath, null);
mod.filename = sourcePath;
mod.paths = Module._nodeModulePaths(path.dirname(sourcePath));
try {
  mod._compile(transformed, sourcePath);
} finally {
  Module._load = originalLoad;
}

const { __VideoModeCard: VideoModeCard, __IdeaVideoCard: IdeaVideoCard } = mod.exports;
const noop = () => {};
const common = {
  toast: noop, voices: [], voicesLoading: false, voicesError: '',
  onRetryVoices: noop, onDone: noop, onOpen: noop, onBack: noop,
};
const cases = [
  ['Clips + Captions', VideoModeCard, { ...common, mode: 'captions', selectedMode: 'captions' }],
  ['Clips + Post Text', VideoModeCard, { ...common, mode: 'post', selectedMode: 'post' }],
  ['Clips + AI Voiceover', VideoModeCard, { ...common, mode: 'voiceover', selectedMode: 'voiceover' }],
  ['Long Video', VideoModeCard, { ...common, mode: 'long', selectedMode: 'long' }],
  ['Story Video', VideoModeCard, { ...common, mode: 'story', selectedMode: 'story' }],
  ['Create My Own Video', IdeaVideoCard, { ...common, usage: { cfToday: 0, voiceMonth: 0 }, selectedMode: 'idea' }],
];

let failed = 0;
for (const [name, Comp, props] of cases) {
  try {
    const html = renderToString(React.createElement(Comp, props));
    if (!html || !html.includes('Start')) throw new Error('card did not render its Start button');
    console.log('PASS', name);
  } catch (e) {
    failed++;
    console.error('FAIL', name, '-', e && e.message ? e.message : e);
  }
}
if (failed) {
  console.error(`\n${failed} of ${cases.length} cards failed to render.`);
  process.exit(1);
}
console.log(`\nAll ${cases.length} New project cards rendered.`);

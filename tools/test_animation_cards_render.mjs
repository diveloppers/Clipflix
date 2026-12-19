#!/usr/bin/env node
// Server-renders the Animation Studio card in both states (collapsed card and
// the opened options screen) so a render crash fails here instead of in the app.
import fs from 'node:fs';
import path from 'node:path';
import Module, {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const babel = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/core.js'));
const presetEnv = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/preset-env.js'));
const presetReact = require(path.join(ROOT, 'node_modules/next/dist/compiled/babel/preset-react.js'));
const React = require(path.join(ROOT, 'node_modules/react'));
const {renderToString} = require(path.join(ROOT, 'node_modules/react-dom/server'));

const sourcePath = path.join(ROOT, 'app/components/AnimationStudio.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const transformed = babel.transformSync(source, {
  filename: sourcePath,
  presets: [
    [presetEnv, {targets: {node: 'current'}, modules: 'commonjs'}],
    [presetReact, {runtime: 'automatic'}],
  ],
  babelrc: false,
  configFile: false,
}).code;

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.endsWith('/VoicePicker') || request === './VoicePicker') {
    return {VoicePickerSheet: () => null, __esModule: true};
  }
  if (request.endsWith('/lib/supabase')) return {supabase: {}};
  if (request.endsWith('/lib/captionFonts')) return {normalizeCaptionFont: (v) => v || 'poppins'};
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

const Card = mod.exports.default;
const common = {
  toast: () => {}, projects: [], voices: [], voicesLoading: false, voicesError: '',
  onRetryVoices: () => {}, onDone: () => {}, onStartJob: async () => {},
  onOpen: () => {}, onBack: () => {},
};

let failed = 0;
const cases = [
  ['collapsed card', {...common, selectedMode: null}],
  ['open options', {...common, selectedMode: 'animation'}],
];
for (const [name, props] of cases) {
  try {
    const html = renderToString(React.createElement(Card, props));
    if (!html) throw new Error('empty output');
    if (name === 'collapsed card' && !html.includes('Animation Studio')) throw new Error('card title missing');
    if (name === 'open options' && !html.includes('Start')) throw new Error('Start button missing');
    if (name === 'open options' && !html.includes('Drawn 2D animation, not AI generated video.')) throw new Error('honest note missing');
    console.log('PASS', name);
  } catch (e) {
    failed++;
    console.error('FAIL', name, '-', e && e.message ? e.message : e);
  }
}
if (failed) process.exit(1);
console.log('\nAnimation Studio cards rendered.');

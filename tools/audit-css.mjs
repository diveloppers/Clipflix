#!/usr/bin/env node
// CSS audit: finds className values in app/**/*.js that have no rule in
// app/globals.css or any CSS module, and CSS custom properties used via
// var(--name) that are never defined.
//
// Usage:
//   node tools/audit-css.mjs          # exits 1 when problems are found
//   node tools/audit-css.mjs --warn   # prints a warning, always exits 0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_DIR = path.join(ROOT, 'app');
const WARN_ONLY = process.argv.includes('--warn');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(APP_DIR);
const jsFiles = files.filter((f) => f.endsWith('.js'));
const cssFiles = files.filter((f) => f.endsWith('.css'));

const definedClasses = new Set();
const definedVars = new Set();

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

for (const file of cssFiles) {
  const css = stripCssComments(fs.readFileSync(file, 'utf8'));
  for (const m of css.matchAll(/\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g)) {
    definedClasses.add(m[1]);
  }
  for (const m of css.matchAll(/(--[_a-zA-Z0-9-]+)\s*:/g)) {
    definedVars.add(m[1]);
  }
}

// Also count custom properties defined or written from JS inline styles.
const jsReadFile = new Map();
for (const file of jsFiles) jsReadFile.set(file, fs.readFileSync(file, 'utf8'));
for (const src of jsReadFile.values()) {
  for (const m of src.matchAll(/setProperty\(\s*['"](--[_a-zA-Z0-9-]+)['"]/g)) definedVars.add(m[1]);
  for (const m of src.matchAll(/['"](--[_a-zA-Z0-9-]+)['"]\s*:/g)) definedVars.add(m[1]);
}

const CLASS_TOKEN = /^-?[_a-zA-Z][_a-zA-Z0-9-]*$/;

function splitTokens(text) {
  return String(text || '').split(/\s+/).map((s) => s.trim()).filter((s) => s && CLASS_TOKEN.test(s));
}

function readQuoted(src, start) {
  const quote = src[start];
  let i = start + 1;
  let value = '';
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { value += src[i + 1] || ''; i += 2; continue; }
    if (ch === quote) return { value, end: i + 1 };
    value += ch;
    i++;
  }
  return { value, end: i };
}

function readBalanced(src, start) {
  // start points at '{'
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      i = readQuoted(src, i).end;
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          const inner = readBalanced(src, i + 1);
          i = inner.end;
          continue;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { text: src.slice(start + 1, i), end: i + 1 };
    }
    i++;
  }
  return { text: src.slice(start + 1), end: src.length };
}

function isComparisonOperand(expr, index) {
  let j = index - 1;
  while (j >= 0 && /\s/.test(expr[j])) j--;
  if (j < 0) return false;
  const before = expr.slice(Math.max(0, j - 1), j + 1);
  return before === '==' || before === '!=' || expr[j] === '=' || expr[j] === '!' || expr[j] === '<' || expr[j] === '>';
}

function isCallArgument(expr, index) {
  let depth = 0;
  for (let j = index - 1; j >= 0; j--) {
    const ch = expr[j];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth === 0) {
        let k = j - 1;
        while (k >= 0 && /\s/.test(expr[k])) k--;
        return k >= 0 && /[A-Za-z0-9_$.]/.test(expr[k]);
      }
      depth--;
    }
  }
  return false;
}

function extractFromExpression(expr) {
  const classes = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === "'" || ch === '"') {
      const q = readQuoted(expr, i);
      if (!isComparisonOperand(expr, i) && !isCallArgument(expr, i)) classes.push(...splitTokens(q.value));
      i = q.end;
      continue;
    }
    if (ch === '`') {
      let staticPart = '';
      i++;
      while (i < expr.length) {
        if (expr[i] === '\\') { staticPart += expr[i + 1] || ''; i += 2; continue; }
        if (expr[i] === '`') { i++; break; }
        if (expr[i] === '$' && expr[i + 1] === '{') {
          classes.push(...splitTokens(staticPart));
          staticPart = '';
          const inner = readBalanced(expr, i + 1);
          classes.push(...extractFromExpression(inner.text));
          i = inner.end;
          continue;
        }
        staticPart += expr[i];
        i++;
      }
      classes.push(...splitTokens(staticPart));
      continue;
    }
    i++;
  }
  return classes;
}

const usedClasses = new Map(); // class -> Set(files)
for (const [file, src] of jsReadFile) {
  const rel = path.relative(ROOT, file);
  for (const m of src.matchAll(/\bclassName\s*=\s*/g)) {
    let i = m.index + m[0].length;
    while (i < src.length && /\s/.test(src[i])) i++;
    let classes = [];
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const q = readQuoted(src, i);
      classes = splitTokens(q.value);
    } else if (ch === '{') {
      const b = readBalanced(src, i);
      classes = extractFromExpression(b.text);
    } else if (ch === '`') {
      // uncommon unbraced template literal; parse as expression from backtick
      let end = i + 1;
      while (end < src.length) {
        if (src[end] === '\\') { end += 2; continue; }
        if (src[end] === '`') { end++; break; }
        end++;
      }
      classes = extractFromExpression(src.slice(i, end));
    }
    for (const c of classes) {
      if (!usedClasses.has(c)) usedClasses.set(c, new Set());
      usedClasses.get(c).add(rel);
    }
  }
}

const missingClasses = [...usedClasses.entries()]
  .filter(([name]) => !definedClasses.has(name))
  .sort(([a], [b]) => a.localeCompare(b));

const usedVars = new Map();
for (const [file, src] of jsReadFile) {
  const rel = path.relative(ROOT, file);
  for (const m of src.matchAll(/var\(\s*(--[_a-zA-Z0-9-]+)/g)) {
    if (!usedVars.has(m[1])) usedVars.set(m[1], new Set());
    usedVars.get(m[1]).add(rel);
  }
}
for (const file of cssFiles) {
  const rel = path.relative(ROOT, file);
  const css = stripCssComments(fs.readFileSync(file, 'utf8'));
  for (const m of css.matchAll(/var\(\s*(--[_a-zA-Z0-9-]+)/g)) {
    if (!usedVars.has(m[1])) usedVars.set(m[1], new Set());
    usedVars.get(m[1]).add(rel);
  }
}

const missingVars = [...usedVars.entries()]
  .filter(([name]) => !definedVars.has(name))
  .sort(([a], [b]) => a.localeCompare(b));

const hasIssues = missingClasses.length > 0 || missingVars.length > 0;

if (hasIssues) {
  if (missingClasses.length) {
    console.log(`Unstyled classes (${missingClasses.length}):`);
    for (const [name, where] of missingClasses) {
      console.log(`  .${name}  (${[...where].join(', ')})`);
    }
  }
  if (missingVars.length) {
    console.log(`Undefined CSS variables (${missingVars.length}):`);
    for (const [name, where] of missingVars) {
      console.log(`  ${name}  (${[...where].join(', ')})`);
    }
  }
  if (WARN_ONLY) {
    console.warn(`CSS audit warning: ${missingClasses.length} unstyled class(es), ${missingVars.length} undefined variable(s). Run "npm run audit:css" for details.`);
  } else {
    console.error(`CSS audit failed: ${missingClasses.length} unstyled class(es), ${missingVars.length} undefined variable(s).`);
    process.exit(1);
  }
} else {
  console.log(`CSS audit passed: ${usedClasses.size} classes styled, ${usedVars.size} variables defined.`);
}

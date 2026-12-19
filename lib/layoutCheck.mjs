// Pure layout-check logic shared by /dev/layout-check and its unit tests.
// The DOM runner is intentionally defensive: iframes are same-origin, but a
// screen can still be mid-load or cross-origin, and a checker must never throw.

export const MIN_CONTROL_HEIGHT = 36;
export const MIN_CONTROL_WIDTH = 80;
export const MIN_TAP_TARGET = 40;
export const VERTICAL_TEXT_RATIO = 1.5;

export function selectorFor(el, depth = 4) {
  if (!el || el.nodeType !== 1) return '';
  const parts = [];
  let cur = el;
  let d = 0;
  while (cur && cur.nodeType === 1 && d < depth) {
    let part = String(cur.tagName || '').toLowerCase();
    if (cur.id) { part += '#' + cur.id; parts.unshift(part); break; }
    const cls = String(cur.className || '').split(/\s+/).filter(Boolean).slice(0, 2);
    if (cls.length) part += '.' + cls.join('.');
    parts.unshift(part);
    cur = cur.parentElement;
    d += 1;
  }
  return parts.join(' > ');
}

export function rectOverflows(rect, viewportWidth, tolerance = 1) {
  if (!rect) return false;
  return Number(rect.left) < -tolerance || Number(rect.right) > Number(viewportWidth) + tolerance;
}

export function isVerticalText({ rect, fontSize, text }) {
  const chars = String(text || '').trim();
  if (chars.length <= 3) return false;
  const w = Number(rect && rect.width) || 0;
  const fs = Number(fontSize) || 0;
  if (!fs || !w) return false;
  return w < fs * VERTICAL_TEXT_RATIO;
}

export function isSmallControl({ tagName, rect }) {
  const tag = String(tagName || '').toLowerCase();
  if (!['select', 'input', 'textarea'].includes(tag)) return false;
  const w = Number(rect && rect.width) || 0;
  const h = Number(rect && rect.height) || 0;
  return h < MIN_CONTROL_HEIGHT || w < MIN_CONTROL_WIDTH;
}

export function isSmallTapTarget({ rect, interactive }) {
  if (!interactive) return false;
  const w = Number(rect && rect.width) || 0;
  const h = Number(rect && rect.height) || 0;
  return w < MIN_TAP_TARGET || h < MIN_TAP_TARGET;
}

export function isClippedWithoutEllipsis({ scrollWidth, clientWidth, overflowX, textOverflow, text }) {
  if (!String(text || '').trim()) return false;
  if (!(Number(scrollWidth) > Number(clientWidth) + 1)) return false;
  if (!['hidden', 'clip'].includes(String(overflowX || ''))) return false;
  return String(textOverflow || '') !== 'ellipsis';
}

export function isCovered({ el, elementsAtPoint }) {
  if (!el || !Array.isArray(elementsAtPoint) || !elementsAtPoint.length) return false;
  const top = elementsAtPoint[0];
  if (!top) return false;
  if (top === el || el.contains(top) || top.contains(el)) return false;
  return true;
}

// An element that is visually clipped by a same-size ancestor (the Remotion
// Player, a scroll box, the page shell) does not cause horizontal overflow.
export function hasClippingAncestor(ancestors, viewportWidth) {
  return (ancestors || []).some((a) => (
    a && a.rect &&
    ['hidden', 'clip', 'auto', 'scroll'].includes(String(a.overflowX || '')) &&
    Number(a.rect.left) >= -1 && Number(a.rect.right) <= Number(viewportWidth) + 1
  ));
}

export function summarize(findings, { route = '', width = 0 } = {}) {
  const list = Array.isArray(findings) ? findings : [];
  const label = [route, width ? width + 'px' : ''].filter(Boolean).join(' · ');
  if (!list.length) return `PASS${label ? ' · ' + label : ''}`;
  return `FAIL${label ? ' · ' + label : ''} · ${list.length} problem${list.length === 1 ? '' : 's'}`;
}

function textOf(el) {
  let out = '';
  for (const node of Array.from(el.childNodes || [])) {
    if (node.nodeType === 3) out += node.nodeValue || '';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isVisible(el, win) {
  if (!el || el.nodeType !== 1) return false;
  const tag = String(el.tagName || '').toLowerCase();
  if (['script', 'style', 'link', 'meta', 'head', 'br', 'template', 'noscript'].includes(tag)) return false;
  if (el.hidden) return false;
  let cs = null;
  try { cs = win.getComputedStyle(el); } catch { return false; }
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return !!rect && (rect.width > 0 || rect.height > 0);
}

const INTERACTIVE = 'button, a[href], select, input, textarea, [role="button"], [role="tab"], [role="option"]';

// Run every check against one same-origin iframe document. Returns findings in
// the {route, width, selector, problem} shape.
export function runLayoutChecks(doc, { route = '', width = 0, maxPerCheck = 40 } = {}) {
  const findings = [];
  if (!doc || !doc.body) return findings;
  const win = doc.defaultView;
  const push = (selector, problem) => {
    if (findings.length >= maxPerCheck * 6) return;
    findings.push({ route, width, selector, problem });
  };
  const elements = Array.from(doc.body.querySelectorAll('*'));
  const seenOverflow = new Set();

  for (const el of elements) {
    if (!isVisible(el, win)) continue;
    let cs;
    try { cs = win.getComputedStyle(el); } catch { continue; }
    const rect = el.getBoundingClientRect();
    const selector = selectorFor(el);

    if (rectOverflows(rect, width)) {
      const ancestors = [];
      for (let n = el.parentElement; n && n !== doc.body; n = n.parentElement) {
        let acs;
        try { acs = win.getComputedStyle(n); } catch { acs = null; }
        if (!acs) continue;
        ancestors.push({overflowX: acs.overflowX, rect: n.getBoundingClientRect()});
      }
      const key = selector + ':' + Math.round(rect.right);
      if (!hasClippingAncestor(ancestors, width) && !seenOverflow.has(key)) {
        seenOverflow.add(key);
        push(selector, `overflows horizontally (right ${Math.round(rect.right)}px > ${width}px)`);
      }
    }

    const text = textOf(el);
    if (text) {
      if (isVerticalText({ rect, fontSize: cs.fontSize, text })) {
        push(selector, `vertical text (${Math.round(rect.width)}px wide, font ${Math.round(parseFloat(cs.fontSize) || 0)}px): "${text.slice(0, 40)}"`);
      }
      if (isClippedWithoutEllipsis({
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
        overflowX: cs.overflowX, textOverflow: cs.textOverflow, text,
      })) {
        push(selector, `text clipped without ellipsis (${el.scrollWidth}px in ${el.clientWidth}px): "${text.slice(0, 40)}"`);
      }
    }

    if (isSmallControl({ tagName: el.tagName, rect })) {
      push(selector, `control too small (${Math.round(rect.width)}×${Math.round(rect.height)}px, need ≥${MIN_CONTROL_WIDTH}×${MIN_CONTROL_HEIGHT})`);
    }

    const interactive = el.matches && el.matches(INTERACTIVE);
    if (interactive) {
      if (isSmallTapTarget({ rect, interactive })) {
        push(selector, `tap target too small (${Math.round(rect.width)}×${Math.round(rect.height)}px, need ≥${MIN_TAP_TARGET})`);
      }
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (cx >= 0 && cy >= 0 && cx <= width && cy <= (win.innerHeight || 0)) {
        let atPoint = [];
        try { atPoint = doc.elementsFromPoint(cx, cy); } catch { atPoint = []; }
        if (isCovered({ el, elementsAtPoint: atPoint })) {
          push(selector, `covered by ${selectorFor(atPoint[0]) || 'another element'}`);
        }
      }
    }
  }
  return findings;
}

export function formatFindings(findings) {
  const list = Array.isArray(findings) ? findings : [];
  if (!list.length) return ['PASS · no layout problems found'];
  const lines = list.map((f) => `FAIL · ${f.route || '?'} @ ${f.width || '?'}px · ${f.selector || '?'} · ${f.problem || ''}`);
  lines.push(summarize(list));
  return lines;
}

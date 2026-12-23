// Text boxes: lettering that fits a box drawn on the CAD tab and can be edited
// later. The letters are ordinary polylines (every operation cuts them as is);
// each one also carries `textBox`, what was typed and the box it belongs in, so
// the whole word can be rebuilt. A letter belongs to its text only while its id
// is `<text id>-<n>`: copies made by other tools get new ids and are plain shapes.
//
// spec: { id, text, fontPath, fontName, fit, height, align, valign, spacing,
//         arc, cx, cy, w, h, angle }   lengths mm, angle radians, spacing % of letter size
//   arc     how far round the text runs, degrees: + arches up, - hangs down, 0 straight
//   fit 'fill'    as big as fits, in proportion
//       'stretch' exactly the box, wide and tall
//       'height'  capital letters `height` tall, smaller only if they would not fit

import { loadFontFromArrayBuffer, pathToArcPolylines } from './textEngine';

export const TEXT_DEFAULTS = { text: '', fontPath: '', fontName: '', fit: 'fill', height: 12.7, align: 'center', valign: 'middle', spacing: 0, angle: 0, arc: 0 };

export const textIdOf = e => (e?.textBox && String(e.id).startsWith(`${e.textBox.id}-`) ? e.textBox.id : null);
export const newTextId = () => `txt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The text id when `ids` are all of one text and nothing else. */
export function singleText(entities, ids) {
  if (!ids.length) return null;
  const want = new Set(ids);
  const id = textIdOf(entities.find(e => want.has(e.id)));
  if (!id) return null;
  const all = entities.filter(e => textIdOf(e) === id);
  return all.length === want.size && all.every(e => want.has(e.id)) ? id : null;
}

/** The ids that go with one: a whole text, or just that entity. */
export const withText = (entity, entities) => {
  const id = textIdOf(entity);
  return id ? entities.filter(e => textIdOf(e) === id).map(e => e.id) : [entity.id];
};

/** Copies with new ids; copied text stays editable, as a text of its own. */
export function copyWithNewIds(entities, uuid) {
  const texts = new Map(), counts = new Map();
  return entities.map(e => {
    const old = textIdOf(e);
    if (!old) return { ...e, id: uuid() };
    if (!texts.has(old)) texts.set(old, newTextId());
    const id = texts.get(old), n = counts.get(id) || 0;
    counts.set(id, n + 1);
    return { ...e, id: `${id}-${n}`, textBox: { ...e.textBox, id } };
  });
}

const cos = Math.cos, sin = Math.sin;
export const boxToWorld = (b, x, y) => ({ x: b.cx + x * cos(b.angle) - y * sin(b.angle), y: b.cy + x * sin(b.angle) + y * cos(b.angle) });
export const worldToBox = (b, p) => ({ x: (p.x - b.cx) * cos(b.angle) + (p.y - b.cy) * sin(b.angle), y: -(p.x - b.cx) * sin(b.angle) + (p.y - b.cy) * cos(b.angle) });
export const boxCorners = b => [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => ({ sx, sy, ...boxToWorld(b, sx * b.w / 2, sy * b.h / 2) }));
export const inBox = (b, p) => { const q = worldToBox(b, p); return Math.abs(q.x) <= b.w / 2 && Math.abs(q.y) <= b.h / 2; };

/** The box after dragging corner (sx, sy) to p; the opposite corner stays put. */
export function dragCorner(b, sx, sy, p, min = 1) {
  const q = worldToBox(b, p), ox = -sx * b.w / 2, oy = -sy * b.h / 2;
  const w = Math.max(min, (q.x - ox) * sx), h = Math.max(min, (q.y - oy) * sy);
  const c = boxToWorld(b, ox + sx * w / 2, oy + sy * h / 2);
  return { ...b, w, h, cx: c.x, cy: c.y };
}

const fonts = new Map(); // path → font
export const cachedFont = path => fonts.get(path);
export async function loadFont(path) {
  if (!path) return null;
  if (fonts.has(path)) return fonts.get(path);
  const bytes = await window.electron?.readFontFile?.(path);
  if (!bytes) return null;
  const font = loadFontFromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  fonts.set(path, font);
  return font;
}

// Bend straight lines of glyphs round a circle. Letters are turned, not distorted, and
// keep their gaps on the tight side of the curve, where they would run into each
// other. Several lines share one center.
// Returns one block { paths, x1, x2, y1, y2 } and the radius of the widest line.
function bend(lines, degrees, cap) {
  const up = degrees > 0, sweep = Math.min(350, Math.abs(degrees)) * Math.PI / 180;
  const width = l => l.x2 - l.x1, main = lines.reduce((m, l) => (width(l) > width(m) ? l : m));
  const middle = l => l.base - cap / 2;
  // The innermost line needs some room of its own round the center.
  const inner = lines.reduce((m, l) => Math.max(m, up ? middle(l) - middle(main) : middle(main) - middle(l)), 0);
  const R = Math.max(width(main) / sweep + cap / 2, inner + cap), cy = middle(main) + (up ? R : -R);
  const paths = [];
  for (const l of lines) {
    const r = Math.abs(cy - middle(l)), mid = (l.x1 + l.x2) / 2;
    for (const p of l.paths) {
      const b = p.getBoundingBox(), xm = (b.x1 + b.x2) / 2, t = (xm - mid) / (r - cap / 2), a = up ? t : -t, c = cos(a), s = sin(a);
      const px = r * sin(t), py = cy - (up ? 1 : -1) * r * cos(t);
      const go = (x, y) => { const dx = x - xm, dy = y - middle(l); return [px + dx * c - dy * s, py + dx * s + dy * c]; };
      const q = Object.create(Object.getPrototypeOf(p));
      q.commands = p.commands.map(k => {
        const n = { ...k };
        for (const [X, Y] of [['x', 'y'], ['x1', 'y1'], ['x2', 'y2']]) if (k[X] !== undefined) [n[X], n[Y]] = go(k[X], k[Y]);
        return n;
      });
      paths.push(q);
    }
  }
  const b = paths.map(p => p.getBoundingBox());
  return { radius: R, length: width(main), line: { paths, x1: Math.min(...b.map(q => q.x1)), x2: Math.max(...b.map(q => q.x2)), y1: Math.min(...b.map(q => q.y1)), y2: Math.max(...b.map(q => q.y2)) } };
}

const EM = 100; // layout size; scaled to the box before arcs are fitted

/** { entities, letterHeight, shrunk } for a spec. No entities when there is nothing to draw. */
export function buildText(font, spec, layer = '0') {
  const none = { entities: [], letterHeight: 0, shrunk: false };
  const units = font.unitsPerEm, os2 = font.tables?.os2 || {};
  const cap = (os2.sCapHeight || units * 0.7) / units * EM;
  const pitch = ((os2.sTypoAscender ?? font.ascender) - (os2.sTypoDescender ?? font.descender) + (os2.sTypoLineGap ?? 0)) / units * EM;
  let lines = [];
  spec.text.replace(/\s+$/, '').split('\n').forEach((t, i) => {
    const paths = font.getPaths(t.trimEnd(), 0, i * pitch, EM, { letterSpacing: (spec.spacing || 0) / 100 }).filter(p => p.commands?.length);
    if (!paths.length) return;
    const b = paths.map(p => p.getBoundingBox());
    lines.push({ paths, base: i * pitch, x1: Math.min(...b.map(q => q.x1)), x2: Math.max(...b.map(q => q.x2)), y1: Math.min(...b.map(q => q.y1)), y2: Math.max(...b.map(q => q.y2)) });
  });
  if (!lines.length) return none;
  const curve = spec.arc ? bend(lines, spec.arc, cap) : null;
  if (curve) lines = [curve.line];
  const W = Math.max(...lines.map(l => l.x2 - l.x1)), top = Math.min(...lines.map(l => l.y1)), H = Math.max(...lines.map(l => l.y2)) - top;
  if (!(W > 0 && H > 0)) return none;
  let sx = spec.w / W, sy = spec.h / H, shrunk = false;
  if (spec.fit !== 'stretch') {
    let s = Math.min(sx, sy);
    if (spec.fit === 'height') { const want = spec.height / cap; shrunk = want > s * 1.0001; s = Math.min(s, want); }
    sx = sy = s;
  }
  const share = { left: 0, top: 0, center: 0.5, middle: 0.5, right: 1, bottom: 1 };
  const y0 = -spec.h / 2 + (spec.h - H * sy) * (share[spec.valign] ?? 0.5); // y down, as fonts are
  const { angle, cx, cy } = spec, box = { cx, cy, angle };
  const entities = [];
  for (const l of lines) {
    const x0 = -spec.w / 2 + (spec.w - (l.x2 - l.x1) * sx) * (share[spec.align] ?? 0.5);
    const X = x => (x - l.x1) * sx + x0, Y = y => (y - top) * sy + y0;
    for (const p of l.paths) {
      const commands = p.commands.map(c => ({ ...c, ...(c.x !== undefined && { x: X(c.x), y: Y(c.y) }), ...(c.x1 !== undefined && { x1: X(c.x1), y1: Y(c.y1) }), ...(c.x2 !== undefined && { x2: X(c.x2), y2: Y(c.y2) }) }));
      for (const poly of pathToArcPolylines({ commands }, 0.02)) {
        entities.push({ id: `${spec.id}-${entities.length}`, type: 'polyline', layer, closed: poly.closed, textBox: spec, vertices: poly.vertices.map(v => ({ ...boxToWorld(box, v.x, v.y), bulge: v.bulge || 0 })) });
      }
    }
  }
  // radius and length: the curve through the middle of the capitals, and the text along it.
  return { entities, letterHeight: cap * sy, shrunk, ...(curve && sx === sy && { radius: curve.radius * sx, length: curve.length * sx }) };
}

/** The box of a text after a move / scale / rotate (pt maps a point). */
export const xformBox = (b, xf, pt) => {
  const c = pt({ x: b.cx, y: b.cy }), s = xf.type === 'scale' ? xf.s : 1;
  return { ...b, cx: c.x, cy: c.y, w: b.w * s, h: b.h * s, height: b.height * s, angle: b.angle + (xf.type === 'rotate' ? xf.a : 0) };
};

/**
 * Operations after texts changed from `before` to `after`: one that cut the
 * whole text cuts all of the new letters, and must be calculated again.
 */
export function followText(operations, before, after) {
  const group = list => { const m = new Map(); for (const e of list) { const id = textIdOf(e); if (id) (m.get(id) || m.set(id, []).get(id)).push(e); } return m; };
  const a = group(before), b = group(after);
  const changed = [...a].filter(([id, was]) => b.has(id) && (b.get(id).length !== was.length || b.get(id).some((e, i) => e !== was[i])));
  if (!changed.length) return operations;
  return operations.map(op => {
    let ids = op.selectedIds || [], hit = false;
    for (const [id, was] of changed) {
      const old = new Set(was.map(e => e.id)), n = ids.filter(i => old.has(i)).length;
      if (!n) continue;
      hit = true;
      const now = b.get(id).map(e => e.id);
      ids = n === was.length ? [...ids.filter(i => !old.has(i)), ...now] : ids.filter(i => !old.has(i) || now.includes(i));
    }
    return hit ? { ...op, selectedIds: ids, toolpath: null } : op;
  });
}

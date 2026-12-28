// Dimensions that stay on the drawing. They are kept apart from the shapes, so
// nothing ever cuts or exports them, and they follow the points they were put on.
//
// { id, kind: 'a' | 'x' | 'y', a, b, off }  between two points: straight, across or up
// { id, kind: 'r', of, i, ang, out }        size of a circle (⌀) or an arc (R)

import { piecesOf, snapPoints } from './edit';

const hyp = Math.hypot;

/** Two points and where the cursor is → which way it measures and how far out its line sits. */
export function placeDim(a, b, c) {
  const inX = c.x >= Math.min(a.x, b.x) && c.x <= Math.max(a.x, b.x), inY = c.y >= Math.min(a.y, b.y) && c.y <= Math.max(a.y, b.y);
  const wide = Math.abs(b.x - a.x) > 1e-6, tall = Math.abs(b.y - a.y) > 1e-6;
  if (wide && (!tall || (inX && !inY))) return { kind: 'x', a, b, off: c.y - a.y };
  if (tall && (!wide || (inY && !inX))) return { kind: 'y', a, b, off: c.x - a.x };
  const l = hyp(b.x - a.x, b.y - a.y) || 1;
  return { kind: 'a', a, b, off: (-(b.y - a.y) * (c.x - a.x) + (b.x - a.x) * (c.y - a.y)) / l };
}
export function placeRound(of, i, piece, c) {
  return { kind: 'r', of, i, ang: Math.atan2(c.y - piece.c.y, c.x - piece.c.x), out: hyp(c.x - piece.c.x, c.y - piece.c.y) - piece.r };
}
/** The same dimension with its line pulled to c. */
export function pullDim(d, c, shapes) {
  if (d.kind === 'r') { const s = roundOf(d, shapes); return s ? { ...d, ...placeRound(d.of, d.i, s, c) } : d; }
  if (d.kind === 'x') return { ...d, off: c.y - d.a.y };
  if (d.kind === 'y') return { ...d, off: c.x - d.a.x };
  const l = hyp(d.b.x - d.a.x, d.b.y - d.a.y) || 1;
  return { ...d, off: (-(d.b.y - d.a.y) * (c.x - d.a.x) + (d.b.x - d.a.x) * (c.y - d.a.y)) / l };
}

const roundOf = (d, shapes) => { const e = shapes.find(q => q.id === d.of), s = e && piecesOf(e)[d.i]; return s?.c ? { ...s, whole: e.type === 'circle' } : null; };

/** What to draw: { p, q } the dimension line, ext: extension lines, at: the label, size in mm, mark. */
export function dimLayout(d, shapes) {
  if (d.kind === 'r') {
    const s = roundOf(d, shapes);
    if (!s) return null;
    const u = { x: Math.cos(d.ang), y: Math.sin(d.ang) }, on = k => ({ x: s.c.x + u.x * k, y: s.c.y + u.y * k });
    const end = on(s.r + d.out);
    return s.whole ? { p: on(-s.r), q: on(s.r), tail: d.out > 0 ? end : null, ext: [], at: end, size: s.r * 2, mark: '⌀' }
      : { p: s.c, q: on(s.r), tail: d.out > 0 ? end : null, ext: [], at: end, size: s.r, mark: 'R', one: true };
  }
  const { a, b, off } = d;
  let p, q;
  if (d.kind === 'x') { p = { x: a.x, y: a.y + off }; q = { x: b.x, y: a.y + off }; }
  else if (d.kind === 'y') { p = { x: a.x + off, y: a.y }; q = { x: a.x + off, y: b.y }; }
  else { const l = hyp(b.x - a.x, b.y - a.y) || 1, n = { x: -(b.y - a.y) / l * off, y: (b.x - a.x) / l * off }; p = { x: a.x + n.x, y: a.y + n.y }; q = { x: b.x + n.x, y: b.y + n.y }; }
  return { p, q, ext: [[a, p], [b, q]], at: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, size: hyp(q.x - p.x, q.y - p.y), mark: '' };
}

/** Dimensions after the drawing changed: points move with the shape they were on. */
export function followDims(dims, before, after) {
  if (!dims.length) return dims;
  const now = new Map(after.map(e => [e.id, e])), old = new Map(before.map(e => [e.id, e]));
  const moved = [];
  for (const e of before) {
    const n = now.get(e.id);
    if (!n || n === e) continue;
    const p = snapPoints(e), q = snapPoints(n);
    if (p.length === q.length) p.forEach((s, k) => { if (hyp(s.pt.x - q[k].pt.x, s.pt.y - q[k].pt.y) > 1e-9) moved.push([s.pt, q[k].pt]); });
  }
  const follow = p => { const m = moved.find(([f]) => Math.abs(f.x - p.x) < 1e-3 && Math.abs(f.y - p.y) < 1e-3); return m ? { x: m[1].x, y: m[1].y } : p; };
  const out = [];
  for (const d of dims) {
    if (d.kind !== 'r') { const a = follow(d.a), b = follow(d.b); out.push(a === d.a && b === d.b ? d : { ...d, a, b }); continue; }
    const e = now.get(d.of), was = old.get(d.of);
    if (e && (e === was || piecesOf(e).length === piecesOf(was).length)) { out.push(d); continue; }
    // Its shape was cut up or rounded: look for the same arc again.
    const s = was && piecesOf(was)[d.i];
    let hit = null;
    if (s?.c) for (const k of e ? [e] : after.filter(q => !old.has(q.id))) piecesOf(k).forEach((t, i) => { if (!hit && t.c && hyp(t.c.x - s.c.x, t.c.y - s.c.y) < 1e-3 && Math.abs(t.r - s.r) < 1e-3) hit = { of: k.id, i }; });
    if (hit) out.push({ ...d, ...hit });
  }
  return out;
}

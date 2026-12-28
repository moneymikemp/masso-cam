// Editing shapes: trim, extend, round or cut a corner, mirror, snap points.
//
// Every shape is looked at as a run of pieces, each a straight line or a true
// arc, so a tool works the same on loose lines, on arcs, and on the polylines
// that come out of AutoCAD. Nothing here changes a shape in place.

import { v4 as uuid } from 'uuid';

const TAU = Math.PI * 2;
const TOUCH = 0.01; // mm — ends this close to a line are on it, as drawings go
const hyp = Math.hypot;
const turn = a => ((a % TAU) + TAU) % TAU;

// ── Pieces ───────────────────────────────────────────────────────────────────
// { a, b } a line; { a, b, c, r, a0, sw } an arc around c from angle a0, sweeping sw (+ = counter-clockwise)

const lineSeg = (a, b) => ({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
function arcSeg(c, r, a0, sw) {
  const p = t => ({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
  return { a: p(a0), b: p(a0 + sw), c: { x: c.x, y: c.y }, r, a0, sw };
}
function bulgeSeg(a, b, bulge) {
  const d = hyp(b.x - a.x, b.y - a.y);
  if (!bulge || Math.abs(bulge) < 1e-7 || d < 1e-9) return lineSeg(a, b);
  const k = (1 - bulge * bulge) / (4 * bulge); // center's distance from the chord, in chords, to the left
  const c = { x: (a.x + b.x) / 2 - k * (b.y - a.y), y: (a.y + b.y) / 2 + k * (b.x - a.x) };
  return { ...lineSeg(a, b), c, r: hyp(a.x - c.x, a.y - c.y), a0: Math.atan2(a.y - c.y, a.x - c.x), sw: 4 * Math.atan(bulge) };
}
const flip = s => (s.c ? { ...s, a: s.b, b: s.a, a0: s.a0 + s.sw, sw: -s.sw } : { a: s.b, b: s.a });
const lenOf = s => (s.c ? Math.abs(s.sw) * s.r : hyp(s.b.x - s.a.x, s.b.y - s.a.y));
const pointAt = (s, t) => (s.c ? { x: s.c.x + s.r * Math.cos(s.a0 + s.sw * t), y: s.c.y + s.r * Math.sin(s.a0 + s.sw * t) }
  : { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t });
// Direction of travel at t.
function headingAt(s, t) {
  if (!s.c) { const l = lenOf(s) || 1; return { x: (s.b.x - s.a.x) / l, y: (s.b.y - s.a.y) / l }; }
  const a = s.a0 + s.sw * t, d = Math.sign(s.sw);
  return { x: -d * Math.sin(a), y: d * Math.cos(a) };
}
// Where along the piece (0..1, or past either end) the point nearest to p is.
function along(s, p) {
  if (!s.c) { const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y; return ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / (dx * dx + dy * dy || 1); }
  const full = TAU / Math.abs(s.sw), t = turn(Math.sign(s.sw) * (Math.atan2(p.y - s.c.y, p.x - s.c.x) - s.a0)) / Math.abs(s.sw);
  return t > 1 + (full - 1) / 2 ? t - full : t;
}
const cutSeg = (s, t0, t1) => (s.c ? arcSeg(s.c, s.r, s.a0 + s.sw * t0, s.sw * (t1 - t0)) : lineSeg(pointAt(s, t0), pointAt(s, t1)));
function distTo(s, p) {
  const t = Math.max(0, Math.min(1, along(s, p))), q = pointAt(s, t);
  return { d: hyp(p.x - q.x, p.y - q.y), t };
}

const ellipsePoints = (e, n = 180) => Array.from({ length: n }, (_, i) => {
  const t = i / n * TAU, c = Math.cos(e.rotation || 0), s = Math.sin(e.rotation || 0), x = e.rx * Math.cos(t), y = e.ry * Math.sin(t);
  return { x: e.center.x + x * c - y * s, y: e.center.y + x * s + y * c };
});

/** The lines and arcs a shape is made of. */
export function piecesOf(e) {
  switch (e?.type) {
    case 'line': return [lineSeg(e.start, e.end)];
    case 'arc': return [arcSeg(e.center, e.radius, e.startAngle, turn(e.endAngle - e.startAngle) || TAU)];
    case 'circle': return [arcSeg(e.center, e.radius, 0, TAU)];
    case 'ellipse': { const p = ellipsePoints(e); return p.map((q, i) => lineSeg(q, p[(i + 1) % p.length])); }
    case 'polyline': {
      const v = e.vertices || [], out = [];
      for (let i = 0; i < (e.closed ? v.length : v.length - 1); i++) out.push(bulgeSeg(v[i], v[(i + 1) % v.length], v[i].bulge));
      return out;
    }
    default: return [];
  }
}
const isLoop = e => e.type === 'circle' || e.type === 'ellipse' || !!e.closed;

const vertsOf = (segs, closed) => {
  const s = segs.filter(q => lenOf(q) > 1e-6), out = s.map(q => ({ x: q.a.x, y: q.a.y, ...(q.c && { bulge: Math.tan(q.sw / 4) }) }));
  if (!closed && s.length) out.push({ x: s[s.length - 1].b.x, y: s[s.length - 1].b.y });
  return out;
};
// Letters that are cut up are plain outlines from then on.
const plain = ({ textBox, ...e }) => e;
const asPolyline = (e, segs, closed, id = uuid()) => ({ ...(e.type === 'polyline' ? plain(e) : { type: 'polyline', layer: e.layer || '0' }), id, vertices: vertsOf(segs, closed), closed });
// Arcs are stored counter-clockwise, with angles within half a turn of 0.
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));
const angles = s => ({ startAngle: angle(s.sw > 0 ? s.a0 : s.a0 + s.sw), endAngle: angle(s.sw > 0 ? s.a0 + s.sw : s.a0) });

/** The piece of a shape nearest a point: { i, t, d, piece }. */
export function pieceAt(e, p) {
  let best = null;
  piecesOf(e).forEach((s, i) => { const { d, t } = distTo(s, p); if (!best || d < best.d) best = { i, t, d, piece: s }; });
  return best;
}
/** That piece as a shape of its own, to light it up on screen. */
export const pieceShape = (e, i) => {
  const s = piecesOf(e)[i];
  return s && { type: 'polyline', layer: e.layer, vertices: vertsOf([s], false), closed: false };
};

// ── Crossings ────────────────────────────────────────────────────────────────

// Where two lines/circles cross, carried on past their ends.
function meets(s, q) {
  const out = [];
  if (!s.c && !q.c) {
    const ax = s.b.x - s.a.x, ay = s.b.y - s.a.y, bx = q.b.x - q.a.x, by = q.b.y - q.a.y, d = ax * by - ay * bx;
    if (Math.abs(d) < 1e-9 * (hyp(ax, ay) * hyp(bx, by) || 1)) return out;
    const t = ((q.a.x - s.a.x) * by - (q.a.y - s.a.y) * bx) / d;
    return [{ x: s.a.x + t * ax, y: s.a.y + t * ay }];
  }
  if (s.c && q.c) {
    const dx = q.c.x - s.c.x, dy = q.c.y - s.c.y, D = hyp(dx, dy);
    if (D < 1e-9 || D > s.r + q.r + 1e-6 || D < Math.abs(s.r - q.r) - 1e-6) return out;
    const k = (s.r * s.r - q.r * q.r + D * D) / (2 * D), h = Math.sqrt(Math.max(0, s.r * s.r - k * k)), x = s.c.x + k * dx / D, y = s.c.y + k * dy / D;
    out.push({ x: x - h * dy / D, y: y + h * dx / D });
    if (h > 1e-6) out.push({ x: x + h * dy / D, y: y - h * dx / D });
    return out;
  }
  const L = s.c ? q : s, C = s.c ? s : q, u = headingAt(L, 0);
  const k = (C.c.x - L.a.x) * u.x + (C.c.y - L.a.y) * u.y, px = L.a.x + k * u.x, py = L.a.y + k * u.y, off = hyp(C.c.x - px, C.c.y - py);
  if (off > C.r + 1e-6) return out;
  const h = Math.sqrt(Math.max(0, C.r * C.r - off * off));
  out.push({ x: px + h * u.x, y: py + h * u.y });
  if (h > 1e-6) out.push({ x: px - h * u.x, y: py - h * u.y });
  return out;
}
const onPiece = (s, t) => { const k = TOUCH / (lenOf(s) || 1); return t > -k && t < 1 + k; };

const boxOf = s => (s.c ? { x0: s.c.x - s.r, x1: s.c.x + s.r, y0: s.c.y - s.r, y1: s.c.y + s.r }
  : { x0: Math.min(s.a.x, s.b.x), x1: Math.max(s.a.x, s.b.x), y0: Math.min(s.a.y, s.b.y), y1: Math.max(s.a.y, s.b.y) });
const apart = (a, b, g) => a.x0 > b.x1 + g || b.x0 > a.x1 + g || a.y0 > b.y1 + g || b.y0 > a.y1 + g;

// ── Trim ─────────────────────────────────────────────────────────────────────

/** What is left of a shape after trimming it at the click; null = nothing crosses it there. */
export function trim(target, click, others) {
  const segs = piecesOf(target), n = segs.length, loop = isLoop(target), at = pieceAt(target, click);
  if (!at) return null;
  const u = at.i + at.t, boxes = segs.map(boxOf), hits = [];
  for (const o of others) for (const q of piecesOf(o)) {
    const b = boxOf(q);
    segs.forEach((s, i) => {
      if (apart(boxes[i], b, TOUCH)) return;
      for (const p of meets(s, q)) {
        const t = along(s, p);
        if (onPiece(s, t) && onPiece(q, along(q, p))) hits.push(i + Math.max(0, Math.min(1, t)));
      }
    });
  }
  const lens = segs.map(lenOf), nearEnd = v => (v < 1 && v * lens[0] < TOUCH) || (v > n - 1 && (n - v) * lens[n - 1] < TOUCH);
  let cuts = hits.map(v => (loop ? v % n : v)).filter(v => loop || !nearEnd(v)).sort((a, b) => a - b);
  cuts = cuts.filter((v, i) => !i || v - cuts[i - 1] > 1e-6);
  if (cuts.length < (loop ? 2 : 1)) return null;
  let lo = null, hi = null;
  for (const v of cuts) { if (v <= u) lo = v; else if (hi === null) hi = v; }
  if (loop) { if (lo === null) lo = cuts[cuts.length - 1] - n; if (hi === null) hi = cuts[0] + n; }

  const part = (from, to) => {
    const out = [];
    for (let i = Math.floor(from + 1e-9); i < to - 1e-9; i++) out.push(cutSeg(segs[((i % n) + n) % n], Math.max(0, from - i), Math.min(1, to - i)));
    return out;
  };
  const made = (from, to) => {
    if (target.type === 'line') { const s = cutSeg(segs[0], from, to); return { ...target, id: uuid(), start: s.a, end: s.b }; }
    if (target.type === 'arc' || target.type === 'circle') return { ...target, id: uuid(), type: 'arc', ...angles(cutSeg(segs[0], from, to)) };
    return asPolyline(target, part(from, to), false);
  };
  if (loop) return [made(hi, lo + n)];
  const left = [];
  if (lo !== null) left.push(made(0, lo));
  if (hi !== null) left.push(made(hi, n));
  return left;
}

// ── Extend ───────────────────────────────────────────────────────────────────

/** The shape with the end nearest the click carried on to the next thing it meets; null = nothing there. */
export function extend(target, click, others) {
  const segs = piecesOf(target);
  if (!segs.length || isLoop(target)) return null;
  const n = segs.length, a = segs[0].a, b = segs[n - 1].b, far = hyp(click.x - a.x, click.y - a.y) >= hyp(click.x - b.x, click.y - b.y);
  const s = far ? segs[n - 1] : flip(segs[0]), eps = TOUCH / (lenOf(s) || 1), limit = s.c ? TAU / Math.abs(s.sw) - 1e-6 : Infinity;
  let best = Infinity;
  for (const o of others) for (const q of piecesOf(o)) for (const p of meets(s, q)) {
    let t = along(s, p);
    if (s.c && t < 0) t += TAU / Math.abs(s.sw);
    if (t > 1 + eps && t < limit && t < best && onPiece(q, along(q, p))) best = t;
  }
  if (best === Infinity) return null;
  const longer = cutSeg(s, 0, best);
  if (target.type === 'line') return far ? { ...target, end: longer.b } : { ...target, start: longer.b };
  if (target.type === 'arc') return { ...target, ...angles(longer) };
  return asPolyline(target, far ? [...segs.slice(0, -1), longer] : [flip(longer), ...segs.slice(1)], false, target.id);
}

// ── Corners ──────────────────────────────────────────────────────────────────

// Pieces S (going into the corner) and Q (leaving it), joined by an arc of radius r.
// stretch: straight pieces may be carried on past their ends to meet.
function roundOff(S, Q, r, stretch) {
  const beside = s => (s.c ? [s.r + r, s.r - r].filter(v => v > 1e-6).map(v => ({ c: s.c, r: v, a0: s.a0, sw: s.sw }))
    : [r, -r].map(k => { const h = headingAt(s, 0), o = p => ({ x: p.x - k * h.y, y: p.y + k * h.x }); return lineSeg(o(s.a), o(s.b)); }));
  const out = [];
  for (const x of beside(S)) for (const y of beside(Q)) for (const c of meets(x, y)) {
    const t = along(S, c), q = along(Q, c), T = pointAt(S, t), U = pointAt(Q, q), eS = TOUCH / lenOf(S), eQ = TOUCH / lenOf(Q);
    if (Math.abs(hyp(T.x - c.x, T.y - c.y) - r) > 1e-4 || Math.abs(hyp(U.x - c.x, U.y - c.y) - r) > 1e-4) continue;
    if (t < -eS || q > 1 + eQ) continue;
    if (t > 1 + eS && !(stretch && !S.c)) continue;
    if (q < -eQ && !(stretch && !Q.c)) continue;
    const h = headingAt(S, t), g = headingAt(Q, q), dir = Math.sign(h.x * (c.y - T.y) - h.y * (c.x - T.x));
    const leave = { x: -dir * (U.y - c.y) / r, y: dir * (U.x - c.x) / r };
    if (leave.x * g.x + leave.y * g.y < 0.9999) continue;
    const a0 = Math.atan2(T.y - c.y, T.x - c.x), sw = turn(dir * (Math.atan2(U.y - c.y, U.x - c.x) - a0));
    if (sw < 1e-4 || sw > Math.PI - 1e-4) continue;
    out.push({ t, q, link: arcSeg(c, r, a0, dir * sw), c });
  }
  return out;
}

// The same with a straight cut: `into` back along S and `outOf` on along Q from where they meet.
function cutOff(S, Q, into, outOf, stretch) {
  if (S.c || Q.c) return [];
  const [p] = meets(S, Q);
  if (!p) return [];
  const t = along(S, p) - into / lenOf(S), q = along(Q, p) + outOf / lenOf(Q), eS = TOUCH / lenOf(S), eQ = TOUCH / lenOf(Q);
  if (t < -eS || q > 1 + eQ || (!stretch && (along(S, p) > 1 + eS || along(Q, p) < -eQ))) return [];
  return [{ t, q, link: lineSeg(pointAt(S, t), pointAt(Q, q)), c: p }];
}

// Is m an arc that runs smoothly from one straight side into another?
function rounded(s, m, q) {
  if (s.c || q.c || !m.c) return false;
  const a = headingAt(s, 1), b = headingAt(m, 0), c = headingAt(m, 1), d = headingAt(q, 0);
  return a.x * b.x + a.y * b.y > 0.9999 && c.x * d.x + c.y * d.y > 0.9999;
}

/**
 * Round (`{ radius }`) or cut (`{ d1, d2 }`) the corner between two picks,
 * each { shape, at }. Works between sides of one polyline, loose lines and
 * arcs, and open ends of polylines.
 * → { change: [], add: [], remove: [] } or { why: 'what to tell the person' }.
 */
export function corner(first, second, how) {
  const A = first.shape, B = second.shape, i = pieceAt(A, first.at)?.i, j = pieceAt(B, second.at)?.i;
  const what = how.radius != null ? 'radius' : 'distance';
  if (i == null || j == null || isLoop(A) && A.type !== 'polyline' || isLoop(B) && B.type !== 'polyline') return { why: 'A whole circle or ellipse has no corner. Trim it first' };
  const solve = (S, Q, swap, stretch) => (how.radius != null ? roundOff(S, Q, how.radius, stretch) : cutOff(S, Q, swap ? how.d2 : how.d1, swap ? how.d1 : how.d2, stretch));
  const nearest = (list, p) => list.reduce((m, k) => (!m || hyp(k.c.x - p.x, k.c.y - p.y) < hyp(m.c.x - p.x, m.c.y - p.y) ? k : m), null);

  if (A.id === B.id) {
    const segs = piecesOf(A), n = segs.length, loop = isLoop(A), tries = [];
    if (i === j) return { why: 'Click the other side of the corner' };
    for (const [from, to, swap] of [[i, j, false], [j, i, true]]) {
      const gap = loop ? (to - from + n) % n : to - from;
      // Side by side, or already rounded there: the new corner takes the old one's place.
      if (gap === 1 || (gap === 2 && rounded(segs[from], segs[(from + 1) % n], segs[to]))) tries.push({ from, to, swap, gap });
    }
    const miss = k => hyp(segs[k.from].b.x - first.at.x, segs[k.from].b.y - first.at.y) + hyp(segs[k.from].b.x - second.at.x, segs[k.from].b.y - second.at.y);
    const ends = !loop && Math.min(i, j) === 0 && Math.max(i, j) === n - 1;
    tries.sort((x, y) => x.gap - y.gap || miss(x) - miss(y));
    for (const { from, to, swap, gap } of tries) {
      const hit = nearest(solve(segs[from], segs[to], swap, gap === 2), segs[from].b);
      if (!hit) continue;
      const S = cutSeg(segs[from], 0, hit.t), Q = cutSeg(segs[to], hit.q, 1);
      // Around the loop from Q back to S, or start to end of an open one.
      const list = loop ? [Q, ...Array.from({ length: n - gap - 1 }, (_, k) => segs[(to + 1 + k) % n]), S, hit.link]
        : [...segs.slice(0, from), S, hit.link, Q, ...segs.slice(to + 1)];
      return { change: [asPolyline(A, list, loop, A.id)], add: [], remove: [] };
    }
    if (ends) { // an outline left open at this corner: close it
      const swap = i === 0, hit = nearest(solve(segs[n - 1], segs[0], swap, true), segs[n - 1].b);
      if (hit) return { change: [asPolyline(A, [cutSeg(segs[0], hit.q, 1), ...segs.slice(1, -1), cutSeg(segs[n - 1], 0, hit.t), hit.link], true, A.id)], add: [], remove: [] };
    }
    return { why: tries.length || ends ? `That ${what} is too big for this corner` : 'Pick two sides that meet at a corner' };
  }

  // Two shapes: each as pieces running into the corner, from its open end back.
  const ways = (e, k) => {
    const segs = piecesOf(e), out = [];
    if (e.closed) return out;
    if (k === segs.length - 1) out.push(segs);
    if (k === 0) out.push([...segs].reverse().map(flip));
    return out;
  };
  const wa = ways(A, i), wb = ways(B, j);
  if (!wa.length || !wb.length) return { why: 'Pick two sides of one shape, or the open ends of two' };
  let best = null;
  for (const a of wa) for (const b of wb) {
    const S = a[a.length - 1], Q = flip(b[b.length - 1]);
    for (const hit of solve(S, Q, false, true)) {
      // The clicked parts are the ones that stay.
      const T = hit.link.a, U = hit.link.b, off = (along(S, first.at) > hit.t + 1e-6 ? 1 : 0) + (along(Q, second.at) < hit.q - 1e-6 ? 1 : 0);
      const score = off * 1e7 + hyp(T.x - first.at.x, T.y - first.at.y) + hyp(U.x - second.at.x, U.y - second.at.y);
      if (!best || score < best.score) best = { score, a, b, S, Q, ...hit };
    }
  }
  if (!best) return { why: `Those two don't make a corner, or the ${what} is too big` };
  const S = cutSeg(best.S, 0, best.t), Q = cutSeg(best.Q, best.q, 1);
  const loose = e => e.type === 'line' || e.type === 'arc';
  if (loose(A) && loose(B)) {
    const back = (e, s) => (e.type === 'line' ? { ...e, start: s.a, end: s.b } : { ...e, ...angles(s) });
    const l = best.link, base = { id: uuid(), layer: A.layer || '0' };
    return { change: [back(A, S), back(B, Q)], remove: [],
      add: [l.c ? { ...base, type: 'arc', center: l.c, radius: l.r, ...angles(l) } : { ...base, type: 'line', start: l.a, end: l.b }] };
  }
  const list = [...best.a.slice(0, -1), S, best.link, Q, ...[...best.b.slice(0, -1)].reverse().map(flip)];
  const p = list[0].a, q = list[list.length - 1].b, shut = list.length > 2 && hyp(p.x - q.x, p.y - q.y) < TOUCH;
  return { change: [], add: [asPolyline(A.type === 'polyline' ? A : B, list, shut)], remove: [A.id, B.id] };
}

// ── Offset of open lines ─────────────────────────────────────────────────────

/** An open line, arc or polyline moved over by d: + = to its left (an arc: larger). */
export function offsetOpen(e, d) {
  if (e.type === 'arc') return e.radius + d > 1e-3 ? { ...e, id: uuid(), radius: e.radius + d } : null;
  const segs = piecesOf(e).filter(s => lenOf(s) > 1e-6);
  const over = segs.map(s => {
    if (s.c) { const r = s.r - d * Math.sign(s.sw); return r > 1e-3 ? arcSeg(s.c, r, s.a0, s.sw) : null; }
    const h = headingAt(s, 0), m = p => ({ x: p.x - d * h.y, y: p.y + d * h.x });
    return lineSeg(m(s.a), m(s.b));
  });
  if (!over.length || over.some(s => !s)) return null;
  if (e.type === 'line') return { ...e, id: uuid(), start: over[0].a, end: over[0].b };
  // Neighbours are cut back or carried on to where they now meet.
  for (let i = 0; i + 1 < over.length; i++) {
    const s = over[i], q = over[i + 1], p = segs[i].b;
    if (hyp(s.b.x - q.a.x, s.b.y - q.a.y) < 1e-6) continue;
    const c = meets(s, q).sort((a, b) => hyp(a.x - p.x, a.y - p.y) - hyp(b.x - p.x, b.y - p.y))[0];
    if (c && hyp(c.x - p.x, c.y - p.y) < Math.abs(d) * 10) { over[i] = cutSeg(s, 0, along(s, c)); over[i + 1] = cutSeg(q, along(q, c), 1); }
  }
  const run = [];
  over.forEach((s, i) => { if (i && hyp(over[i - 1].b.x - s.a.x, over[i - 1].b.y - s.a.y) > 1e-6) run.push(lineSeg(over[i - 1].b, s.a)); run.push(s); });
  return asPolyline(e, run, false);
}

const roomIn = segs => Math.abs(segs.reduce((t, s) => t + (s.a.x * s.b.y - s.b.x * s.a.y) / 2 + (s.c ? (s.r * s.r * (s.sw - Math.sin(s.sw))) / 2 : 0), 0));

/**
 * A closed polyline grown (d > 0) or shrunk, side by side: every line stays one
 * line and every arc one arc about the same center. `like` is the same offset
 * worked out from points; null when the sides alone don't give that outline
 * (a side has closed up, or the shape runs into itself).
 */
export function offsetClosed(e, d, round, like) {
  let segs = piecesOf(e).filter(s => lenOf(s) > 1e-6);
  if (segs.length < 2) return null;
  const signed = segs.reduce((t, s) => t + (s.a.x * s.b.y - s.b.x * s.a.y) / 2 + (s.c ? (s.r * s.r * (s.sw - Math.sin(s.sw))) / 2 : 0), 0);
  if (signed < 0) segs = segs.reverse().map(flip);
  const n = segs.length, over = segs.map(s => {
    if (s.c) { const r = s.r + d * Math.sign(s.sw); return r > 1e-3 ? arcSeg(s.c, r, s.a0, s.sw) : null; }
    const h = headingAt(s, 0), m = p => ({ x: p.x + d * h.y, y: p.y - d * h.x });
    return lineSeg(m(s.a), m(s.b));
  });
  if (over.some(s => !s)) return null;
  const from = Array(n).fill(0), to = Array(n).fill(1), corner = Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, s = over[i], q = over[j], p = segs[i].b;
    if (hyp(s.b.x - q.a.x, s.b.y - q.a.y) < TOUCH / 4) continue;
    const h = headingAt(segs[i], 1), k = headingAt(segs[j], 0), bend = h.x * k.y - h.y * k.x;
    if (round && bend * d > 0) { corner[i] = arcSeg(p, Math.abs(d), Math.atan2(s.b.y - p.y, s.b.x - p.x), Math.atan2(bend, h.x * k.x + h.y * k.y)); continue; }
    const c = meets(s, q).sort((a, b) => hyp(a.x - p.x, a.y - p.y) - hyp(b.x - p.x, b.y - p.y))[0];
    if (!c) return null;
    to[i] = along(s, c); from[j] = along(q, c);
  }
  if (over.some((_, i) => to[i] - from[i] < 1e-6)) return null;
  const run = over.flatMap((s, i) => [from[i] || to[i] !== 1 ? cutSeg(s, from[i], to[i]) : s, corner[i]]).filter(Boolean);
  const size = run.reduce((t, s) => t + lenOf(s), 0), want = roomIn(like.map((a, i) => lineSeg(a, like[(i + 1) % like.length])));
  return Math.abs(roomIn(run) - want) < size * TOUCH * 2 ? asPolyline(e, run, true) : null;
}

// ── Join and explode ─────────────────────────────────────────────────────────

/**
 * Open lines, arcs and polylines whose ends meet, made into as few polylines as
 * possible; arcs stay arcs. Ends up to `gap` apart count as meeting.
 * → { remove: [ids], add: [shapes] }; both empty when nothing meets.
 */
export function join(shapes, gap = 0.25) {
  const left = shapes.filter(e => ['line', 'arc', 'polyline'].includes(e.type) && !e.closed).map(e => ({ e, segs: piecesOf(e).filter(s => lenOf(s) > 1e-6) })).filter(q => q.segs.length);
  const ends = c => [c.segs[0].a, c.segs[c.segs.length - 1].b], d = (p, q) => hyp(p.x - q.x, p.y - q.y), back = segs => [...segs].reverse().map(flip);
  const out = { remove: [], add: [], from: {} };
  while (left.length) {
    const run = { ...left.shift(), ids: null };
    run.ids = [run.e.id];
    for (;;) { // always the closest end next, so an exact match wins over a near one
      const [a, b] = ends(run);
      if (run.ids.length > 1 && d(a, b) < TOUCH) break;
      let best = null;
      left.forEach((q, i) => { const [s, t] = ends(q); for (const [k, v] of [['bs', d(b, s)], ['bt', d(b, t)], ['at', d(a, t)], ['as', d(a, s)]]) if (v <= gap && (!best || v < best.v)) best = { i, k, v }; });
      if (!best) break;
      const [q] = left.splice(best.i, 1), k = best.k;
      run.segs = k === 'bs' ? [...run.segs, ...q.segs] : k === 'bt' ? [...run.segs, ...back(q.segs)] : k === 'at' ? [...q.segs, ...run.segs] : [...back(q.segs), ...run.segs];
      run.ids.push(q.e.id);
    }
    const [a, b] = ends(run), shut = run.segs.length > 1 && d(a, b) <= gap;
    if (run.ids.length < 2 && !shut) continue;
    // Small gaps are closed by running each piece on to where the next begins.
    const v = run.segs.map(s => ({ x: s.a.x, y: s.a.y, ...(s.c && { bulge: Math.tan(s.sw / 4) }) }));
    if (!shut) v.push({ x: b.x, y: b.y });
    out.remove.push(...run.ids);
    const id = uuid();
    out.from[id] = run.ids;
    out.add.push({ id, type: 'polyline', layer: run.e.layer || '0', vertices: v, closed: shut });
  }
  return out;
}

/** Polylines taken apart into their lines and arcs. → { remove, add } */
export function explode(shapes) {
  const out = { remove: [], add: [], from: {} };
  for (const e of shapes) {
    if (e.type !== 'polyline') continue;
    out.remove.push(e.id);
    for (const s of piecesOf(e)) {
      if (lenOf(s) < 1e-6) continue;
      const base = { id: uuid(), layer: e.layer || '0' };
      out.from[base.id] = [e.id];
      out.add.push(s.c ? { ...base, type: 'arc', center: s.c, radius: s.r, ...angles(s) } : { ...base, type: 'line', start: s.a, end: s.b });
    }
  }
  return out;
}

// ── Mirror ───────────────────────────────────────────────────────────────────

export function mirrorShape(e, p1, p2) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y, l = hyp(dx, dy);
  if (l < 1e-9) return { ...plain(e), id: uuid() };
  const ux = dx / l, uy = dy / l, axis = Math.atan2(dy, dx);
  const m = p => { const x = p.x - p1.x, y = p.y - p1.y, k = 2 * (x * ux + y * uy); return { x: p1.x + k * ux - x, y: p1.y + k * uy - y }; };
  const base = { ...plain(e), id: uuid() };
  switch (e.type) {
    case 'line': return { ...base, start: m(e.start), end: m(e.end) };
    case 'circle': return { ...base, center: m(e.center) };
    case 'arc': return { ...base, center: m(e.center), startAngle: angle(2 * axis - e.endAngle), endAngle: angle(2 * axis - e.startAngle) };
    case 'ellipse': return { ...base, center: m(e.center), rotation: 2 * axis - (e.rotation || 0) };
    case 'polyline': return { ...base, vertices: e.vertices.map(v => ({ ...m(v), ...(v.bulge && { bulge: -v.bulge }) })) }; // arcs bend the other way
    default: return base;
  }
}

// ── Snap points ──────────────────────────────────────────────────────────────

/** Ends, middles and centers of a shape. */
export function snapPoints(e) {
  if (e.type === 'circle' || e.type === 'ellipse') {
    const c = Math.cos(e.rotation || 0), s = Math.sin(e.rotation || 0), rx = e.radius ?? e.rx, ry = e.radius ?? e.ry;
    return [{ pt: e.center, type: 'center' }, ...[[rx, 0], [0, ry], [-rx, 0], [0, -ry]].map(([x, y]) => ({ pt: { x: e.center.x + x * c - y * s, y: e.center.y + x * s + y * c }, type: 'endpoint' }))];
  }
  const segs = piecesOf(e), out = [];
  segs.forEach((s, i) => {
    out.push({ pt: s.a, type: 'endpoint' }, { pt: pointAt(s, 0.5), type: 'midpoint' });
    if (s.c) out.push({ pt: s.c, type: 'center' });
    if (i === segs.length - 1 && !e.closed) out.push({ pt: s.b, type: 'endpoint' });
  });
  return out;
}

/** Where a line from `from` just touches an arc or circle of a shape. */
export function tangentPoints(e, from) {
  const out = [];
  for (const s of piecesOf(e)) {
    if (!s.c) continue;
    const dx = from.x - s.c.x, dy = from.y - s.c.y, d = hyp(dx, dy);
    if (d <= s.r + 1e-6) continue; // from inside there is none
    const a = Math.atan2(dy, dx), k = Math.acos(s.r / d);
    for (const t of [a + k, a - k]) { const p = { x: s.c.x + s.r * Math.cos(t), y: s.c.y + s.r * Math.sin(t) }; if (onPiece(s, along(s, p))) out.push(p); }
  }
  return out;
}

/** Nearest crossing of any two shapes within `reach` of p. */
export function crossingNear(shapes, p, reach) {
  const near = [];
  for (const e of shapes) for (const s of piecesOf(e)) if (distTo(s, p).d < reach) near.push(s);
  let best = null, bd = reach;
  for (let i = 0; i < near.length && i < 60; i++) for (let j = i + 1; j < near.length && j < 60; j++) for (const q of meets(near[i], near[j])) {
    const d = hyp(q.x - p.x, q.y - p.y);
    if (d < bd && onPiece(near[i], along(near[i], q)) && onPiece(near[j], along(near[j], q))) { bd = d; best = q; }
  }
  return best && { ...best, d: bd };
}

// ── Points back into lines and arcs ──────────────────────────────────────────

// A closed run without the points that add nothing (none further off than tol).
function fewer(p, tol) {
  const n = p.length, keep = new Uint8Array(n);
  let far = 0;
  for (let i = 1; i < n; i++) if (hyp(p[i].x - p[0].x, p[i].y - p[0].y) > hyp(p[far].x - p[0].x, p[far].y - p[0].y)) far = i;
  keep[0] = keep[far] = 1;
  const todo = [[0, far], [far, n]];
  while (todo.length) {
    const [i, j] = todo.pop(), s = lineSeg(p[i], p[j % n]);
    let worst = tol, at = -1;
    for (let k = i + 1; k < j; k++) { const { d } = distTo(s, p[k]); if (d > worst) { worst = d; at = k; } }
    if (at > 0) { keep[at] = 1; todo.push([i, at], [at, j]); }
  }
  return p.filter((_, i) => keep[i]);
}

/** Vertices for a closed run of points, with true arcs where the points came from one. */
export function withArcs(points, tol = 0.01) {
  const p = fewer(points.map(q => ({ x: q.x, y: q.y })), tol * 0.4), n = p.length;
  if (n < 5) return p;
  const at = i => p[((i % n) + n) % n];
  const bend = i => { const a = at(i - 1), b = at(i), c = at(i + 1), x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y; return Math.atan2(x * v - y * u, x * u + y * v); };
  const chord = i => hyp(at(i + 1).x - at(i).x, at(i + 1).y - at(i).y);
  // Longest arc from point i: { len, bulge }
  const reach = (i, most) => {
    const dir = Math.sign(bend(i + 1));
    if (!dir) return null;
    let good = null, sum = 0, miss = 0;
    for (let k = 2; k <= most && miss < 8; k++) {
      const b = bend(i + k - 1);
      if (Math.sign(b) !== dir || Math.abs(b) > Math.PI / 6) break;
      sum += Math.abs(b);
      const a = at(i), z = at(i + k), m = at(i + (k >> 1));
      if (sum > Math.PI * 0.9 || hyp(z.x - a.x, z.y - a.y) < 1e-6) break;
      const ax = m.x - a.x, ay = m.y - a.y, bx = z.x - a.x, by = z.y - a.y, D = 2 * (ax * by - ay * bx);
      if (Math.abs(D) < 1e-12) { miss++; continue; }
      const A2 = ax * ax + ay * ay, B2 = bx * bx + by * by, cx = (by * A2 - ay * B2) / D, cy = (ax * B2 - bx * A2) / D, r = hyp(cx, cy);
      let ok = r < 1e5;
      for (let q = 0; ok && q <= k; q++) {
        if (Math.abs(hyp(at(i + q).x - a.x - cx, at(i + q).y - a.y - cy) - r) > tol) ok = false;
        if (q < k) { const c = chord(i + q) / 2; if (c > r || r - Math.sqrt(r * r - c * c) > 0.15) ok = false; } // really a flat side
      }
      if (!ok) { miss++; continue; } // a short run may not show its true radius yet
      miss = 0;
      const sw = turn(dir * (Math.atan2(by - cy, bx - cx) - Math.atan2(-cy, -cx)));
      if (k >= 4) good = { len: k, bulge: dir * Math.tan(sw / 4) };
    }
    return good;
  };
  // Start at the end of the longest straight side: no arc runs through it.
  let s0 = 0;
  for (let i = 1; i < n; i++) if (chord(i - 1) > chord(s0 - 1) + 1e-6) s0 = i;
  const out = [];
  for (let k = 0; k < n;) {
    const r = reach(s0 + k, n - k);
    if (r) { out.push({ ...at(s0 + k), bulge: r.bulge }); k += r.len; } else { out.push(at(s0 + k)); k++; }
  }
  return out;
}

// Plasma Cut operation — the PLASMA screen's toolpath.
//
// A torch cuts through in one pass, so there are no depths, plunges, tabs
// or Z moves at all: each cut is a rapid to the pierce point, torch on,
// lead-in, the kerf-compensated profile, optional overcut, torch off. The
// DMD-C3 Plasma Control app fills in the pierce itself (touch-off, pierce
// height, delay, cut height) from its Material Library when it runs the
// program, so the program stays material-independent apart from the kerf.
//
//  - Holes vs outlines are worked out from nesting: a closed shape inside
//    an odd number of others is a hole, otherwise an outline (so a part
//    nested inside another part's hole is an outline again).
//  - Kerf: half a kerf outward on outlines, inward on holes.
//  - Direction: outlines clockwise, holes counter-clockwise (standard for a
//    clockwise-swirl torch — the square side of the cut is on the part).
//    Either way the scrap is on the LEFT of travel, so the lead-in always
//    comes from the left.
//  - Order: deepest first (holes before the outline around them; a part
//    inside a hole before that hole), nearest next within the same depth.
//  - Open shapes are cut on the line, as drawn.
//  - Scrap narrower than the kerf (a slot between two letters, a pinch in a
//    cut-out, a thin notch into an outline) is cut down its centerline,
//    spliced into the shape's cut — see narrowSlots.js.
//  - Outlines start at the middle of their longest straight run, unless the
//    outline entity carries a `leadAt` point (set by Nest → Apply): then they
//    start at the nearest point to it, so the lead-in lands where the nester
//    left room for it.

import { offsetPolyline, isClockwise, pointInPolygon, stripClose, polygonArea } from './offset.js';
import { narrowCenterlines, spliceSlots } from './narrowSlots.js';
import { distToPath } from './duplicates.js';

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function bounds(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Starts a closed loop (no closing point) at the middle of its longest segment — a straight run is the cleanest place to pierce, lead in and close. */
function startOnLongestSegment(loop) {
  let best = 0, bestLen = -1;
  for (let i = 0; i < loop.length; i++) {
    const len = dist(loop[i], loop[(i + 1) % loop.length]);
    if (len > bestLen) { bestLen = len; best = i; }
  }
  const a = loop[best], b = loop[(best + 1) % loop.length];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return [mid, ...loop.slice(best + 1), ...loop.slice(0, best + 1)];
}

/** Starts a closed loop (no closing point) at the point on it nearest to `pt`. */
function startNearest(loop, pt) {
  let best = 0, bestD = Infinity, bestP = loop[0];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const ex = b.x - a.x, ey = b.y - a.y, len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((pt.x - a.x) * ex + (pt.y - a.y) * ey) / len2)) : 0;
    const q = { x: a.x + t * ex, y: a.y + t * ey };
    const d = dist(q, pt);
    if (d < bestD) { bestD = d; best = i; bestP = q; }
  }
  const next = loop.slice(best + 1).concat(loop.slice(0, best + 1));
  // Don't double a vertex when the nearest point is one.
  if (dist(bestP, next[0]) < 1e-6) return next;
  if (dist(bestP, next[next.length - 1]) < 1e-6) return [next[next.length - 1], ...next.slice(0, -1)];
  return [bestP, ...next];
}

/**
 * The kerf-compensated cut paths of a closed shape (CCW `loop`, no closing
 * point), in cut direction, not yet started anywhere — biggest first. An
 * outline gives one. A hole that's narrower than the kerf somewhere comes
 * apart when it's offset inward, into a path per wide-enough piece; each
 * is cut. Empty if the kerf doesn't fit at all.
 */
function kerfPaths(loop, isHole, kerf) {
  let paths = [loop];
  if (kerf > 0) {
    paths = offsetPolyline(loop, isHole ? kerf / 2 : -kerf / 2, true)
      .filter(r => r && r.length >= 4)
      .map(r => stripClose(r)) // CCW
      .sort((a, b) => polygonArea(b) - polygonArea(a));
    if (!isHole) paths = paths.slice(0, 1);
  }
  return isHole ? paths : paths.map(p => [...p].reverse()); // outlines clockwise
}

/** Points `length` along a closed loop from its start (for the overcut past the start point). */
function walkAlong(loop, length) {
  const out = [];
  let left = length;
  for (let i = 0; i < loop.length && left > 1e-6; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const seg = dist(a, b);
    if (seg <= 1e-9) continue;
    if (seg >= left) {
      out.push({ x: a.x + ((b.x - a.x) * left) / seg, y: a.y + ((b.y - a.y) * left) / seg });
      break;
    }
    out.push(b);
    left -= seg;
  }
  return out;
}

/**
 * Lead-in onto `loop[0]` from the left of travel (the scrap side). Arc: a
 * quarter circle of radius `length` ending tangent at the start (always
 * counter-clockwise, since it turns toward the path from the left). Line:
 * straight in, square to the path. Shrunk until the pierce point is on the
 * scrap side of the cut; null if even a short one doesn't fit.
 */
// A lead-in needs steel around it: no part under the pierce or its path, this one
// or a neighbour, and room for the pierce to splash.
const PIERCE_CLEAR = 1.5; // mm past the kerf

function leadPath(lead) {
  const { pierce, move } = lead;
  if (move.type === 'feed') return [pierce, { x: (pierce.x + move.x) / 2, y: (pierce.y + move.y) / 2 }];
  const c = { x: pierce.x + move.i, y: pierce.y + move.j }, r = Math.hypot(move.i, move.j), a = Math.atan2(-move.j, -move.i);
  return [0, 0.25, 0.5, 0.75].map(t => ({ x: c.x + r * Math.cos(a + t * Math.PI / 2), y: c.y + r * Math.sin(a + t * Math.PI / 2) }));
}

// How far the lead-in stays from every other shape; negative = it is in a part.
function leadRoom(lead, self, closed) {
  let room = Infinity;
  const path = leadPath(lead), p = path[0];
  let inside = 0;
  for (const o of closed) {
    const b = o.box, reach = 40;
    const far = path.every(q => q.x < b.minX - reach || q.x > b.maxX + reach || q.y < b.minY - reach || q.y > b.maxY + reach);
    if (far) continue;
    if (pointInPolygon(p, o.loop)) inside++;
    if (o !== self) for (const q of path) room = Math.min(room, distToPath(q, o.ring));
  }
  return inside % 2 === 1 ? -1 : room;
}

/**
 * Turns `loop` so it starts where the lead-in has room. Keeps the start it has if
 * that works; otherwise the longest straight runs, then anywhere along the cut,
 * then shorter leads. `clear` = false when nothing did.
 */
function placeLead(loop, self, closed, style, length, kerf) {
  const need = kerf / 2 + PIERCE_CLEAR;
  const room = (l, len) => { const lead = leadIn(l, self.isHole, style, len); return lead ? leadRoom(lead, self, closed) : -2; };
  if (style === 'none' || room(loop, length) >= need) return { loop, length, clear: true };
  const n = loop.length, seg = loop.map((p, i) => dist(p, loop[(i + 1) % n])), total = seg.reduce((a, b) => a + b, 0);
  const at = (i, t) => { const a = loop[i], b = loop[(i + 1) % n]; return [{ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, ...loop.slice(i + 1), ...loop.slice(0, i + 1)]; };
  const starts = [];
  seg.map((l, i) => [l, i]).filter(([l]) => l > 2 * length).sort((a, b) => b[0] - a[0]).slice(0, 12).forEach(([, i]) => { for (const t of [0.5, 0.25, 0.75, 0.1, 0.9]) starts.push([i, t]); });
  for (let k = 0; k < 36; k++) { let s = total * k / 36, i = 0; while (i < n - 1 && s > seg[i]) s -= seg[i++]; starts.push([i, seg[i] > 0 ? Math.min(0.98, s / seg[i]) : 0]); }
  let best = { loop, length, r: room(loop, length) };
  for (const len of [length, length / 2, length / 4]) {
    for (const [i, t] of starts) {
      const l = at(i, t), r = room(l, len);
      if (r >= need) return { loop: l, length: len, clear: true };
      if (r > best.r) best = { loop: l, length: len, r };
    }
  }
  // Nothing has full room. A lead in the scrap is still better than none; one in a part is not.
  return { loop: best.loop, length: best.r > kerf / 2 ? best.length : 0, clear: false };
}

function leadIn(loop, isHole, style, length) {
  const P = loop[0], Q = loop[1];
  const len = dist(P, Q);
  if (len < 1e-9 || length <= 0) return null;
  const tx = (Q.x - P.x) / len, ty = (Q.y - P.y) / len;
  const nx = -ty, ny = tx; // left of travel
  let R = length;
  if (isHole) {
    const b = bounds(loop);
    R = Math.min(R, Math.min(b.w, b.h) * 0.25);
  }
  for (let attempt = 0; attempt < 5 && R > 0.2; attempt++, R /= 2) {
    const pierce = style === 'line' ? { x: P.x + nx * R, y: P.y + ny * R } : { x: P.x + nx * R - tx * R, y: P.y + ny * R - ty * R };
    const inScrap = isHole ? pointInPolygon(pierce, loop) : !pointInPolygon(pierce, loop);
    if (!inScrap) continue;
    return style === 'line'
      ? { pierce, move: { type: 'feed', x: P.x, y: P.y } }
      : // Center C = P + R·N; the pierce point is C − R·T, so C sits R·T from it (G3 I/J).
        { pierce, move: { type: 'arc_ccw', x: P.x, y: P.y, i: tx * R, j: ty * R } };
  }
  return null;
}

/**
 * Joins loose pieces (lines, arcs, open polylines — how many DXF parts are
 * drawn) end to end into as few paths as possible; a path whose ends meet is
 * a closed shape. pieces: [{ pts, ids }] → [{ profile, closed, ids }].
 * Ends that meet exactly (within `snap`) are joined first; whatever is still
 * open then gets a second pass that bridges gaps up to `gapSnap` (0.25 mm,
 * about 0.01") — real DXFs often leave hairline gaps in an outline.
 */
export function chainPieces(pieces, snap = 0.01, gapSnap = 0.25) {
  const first = chainOnce(pieces, snap);
  const open = first.filter(c => !c.closed);
  if (!open.length || gapSnap <= snap) return first;
  return [...first.filter(c => c.closed), ...chainOnce(open.map(c => ({ pts: c.profile, ids: c.ids })), gapSnap)];
}

function chainOnce(pieces, snap) {
  const left = pieces.filter(p => p.pts && p.pts.length >= 2).map(p => ({ ...p, used: false }));
  const out = [];
  for (const seed of left) {
    if (seed.used) continue;
    seed.used = true;
    let chain = [...seed.pts];
    const ids = [...(seed.ids || [])];
    let grew = true;
    while (grew && dist(chain[0], chain[chain.length - 1]) > snap) {
      grew = false;
      for (const piece of left) {
        if (piece.used) continue;
        const a = piece.pts[0], b = piece.pts[piece.pts.length - 1];
        const head = chain[0], tail = chain[chain.length - 1];
        if (dist(tail, a) <= snap) chain = [...chain, ...piece.pts.slice(1)];
        else if (dist(tail, b) <= snap) chain = [...chain, ...[...piece.pts].reverse().slice(1)];
        else if (dist(head, b) <= snap) chain = [...piece.pts.slice(0, -1), ...chain];
        else if (dist(head, a) <= snap) chain = [...[...piece.pts].reverse().slice(0, -1), ...chain];
        else continue;
        piece.used = true;
        ids.push(...(piece.ids || []));
        grew = true;
      }
    }
    const closed = chain.length >= 4 && dist(chain[0], chain[chain.length - 1]) <= snap;
    if (closed) chain[chain.length - 1] = { ...chain[0] }; // exactly closed, no sliver segment
    out.push({ profile: chain, closed, ids });
  }
  return out;
}

export function generatePlasma(op, shapes) {
  const p = op.params || {};
  const kerf = Math.max(0, p.kerf ?? 1.143);
  const feed = p.feedRate || 3556;
  const leadStyle = p.leadInStyle === 'line' ? 'line' : p.leadInStyle === 'none' ? 'none' : 'arc';
  const leadLen = Math.max(0, p.leadInLength ?? 3.556);
  const overcut = Math.max(0, p.overcut ?? 0);
  const warnings = [];

  if (!shapes.length) return { moves: [], warnings: ['No entities selected'], contours: [] };

  // Closed shapes, CCW-normalised (the offset engine's convention), without a closing point.
  const closed = [];
  const open = [];
  const nearlyClosed = [];
  for (const s of shapes) {
    if (!s.profile || s.profile.length < 2) continue;
    if (s.closed) {
      let loop = stripClose([...s.profile]);
      if (loop.length < 3) continue;
      if (isClockwise(loop)) loop = [...loop].reverse();
      closed.push({ loop, leadAt: s.leadAt });
    } else {
      open.push({ pts: s.profile });
      const a = s.profile[0], b = s.profile[s.profile.length - 1], gap = dist(a, b), around = s.profile.reduce((t, q, i) => (i ? t + dist(q, s.profile[i - 1]) : 0), 0);
      if (gap < 3 && around > gap * 10 && s.profile.length > 2) nearlyClosed.push(gap);
    }
  }

  // Nesting depth: how many other closed shapes contain this one.
  for (const c of closed) {
    const probe = c.loop[0];
    c.depth = closed.filter(o => o !== c && pointInPolygon(probe, o.loop)).length;
    c.isHole = c.depth % 2 === 1;
    c.ring = [...c.loop, c.loop[0]];
    c.box = bounds(c.loop);
  }

  // Kerf offset and cut direction.
  const cuts = [], leadFor = new Map();
  let splitHoles = 0, slotCount = 0, tight = 0;
  for (const c of closed) {
    // Start each loop first, so the narrow-slot spurs spliced in after never hold the lead-in.
    const started = kerfPaths(c.loop, c.isHole, kerf).map(path => {
      const spot = placeLead(c.leadAt && !c.isHole ? startNearest(path, c.leadAt) : startOnLongestSegment(path), c, closed, leadStyle, leadLen, kerf);
      if (!spot.clear) tight++;
      leadFor.set(spot.loop[0], spot.length); // slots spliced in later keep the first point
      return spot.loop;
    });
    const { loops, open: slotLines, slots } = kerf > 0
      ? spliceSlots(started, narrowCenterlines(c.loop, c.isHole, kerf), kerf)
      : { loops: started, open: [], slots: 0 };
    slotCount += slots;
    if (!loops.length && !slotLines.length) {
      warnings.push(`A ${c.isHole ? 'hole' : 'shape'} is too small for a ${kerf.toFixed(2)} mm kerf — skipped.`);
      continue;
    }
    if (loops.length > 1) splitHoles++;
    for (const loop of loops) cuts.push({ kind: c.isHole ? 'hole' : 'outline', depth: c.depth, loop });
    for (const pts of slotLines) cuts.push({ kind: 'open', depth: c.depth, pts });
  }
  if (slotCount) warnings.push(`${slotCount} spot${slotCount === 1 ? '' : 's'} narrower than the kerf cut down the centerline — the walls there are cut back slightly.`);
  if (splitHoles) warnings.push(`${splitHoles} hole${splitHoles === 1 ? ' is' : 's are'} still in separate pieces — narrower than half the kerf somewhere, too thin to cut through.`);
  for (const o of open) cuts.push({ kind: 'open', depth: Infinity, pts: o.pts });

  // Deepest first, nearest next within a depth.
  const order = [];
  let here = { x: 0, y: 0 };
  const remaining = [...cuts];
  while (remaining.length) {
    const deepest = Math.max(...remaining.map(c => c.depth));
    let bestI = -1, bestD = Infinity;
    remaining.forEach((c, i) => {
      if (c.depth !== deepest) return;
      const start = c.loop ? c.loop[0] : c.pts[0];
      const d = dist(here, start);
      if (d < bestD) { bestD = d; bestI = i; }
    });
    const next = remaining.splice(bestI, 1)[0];
    order.push(next);
    here = next.loop ? next.loop[0] : next.pts[next.pts.length - 1];
  }

  const moves = [];
  const contours = [];
  let skippedLeads = 0;
  let dots = 0;
  for (const c of order) {
    if (c.kind === 'open') {
      // A dot or a zero-length line in the drawing: pierced in place (a drill
      // mark, if that's what it's for), and counted so the warning shows it.
      if (c.pts.every(p => Math.hypot(p.x - c.pts[0].x, p.y - c.pts[0].y) < 0.05)) dots++;
      moves.push({ type: 'rapid', x: c.pts[0].x, y: c.pts[0].y });
      moves.push({ type: 'torch_on' });
      for (let i = 1; i < c.pts.length; i++) moves.push({ type: 'feed', x: c.pts[i].x, y: c.pts[i].y, f: feed });
      moves.push({ type: 'torch_off' });
      continue;
    }
    const loop = c.loop;
    contours.push([...loop]);
    const room = leadFor.get(loop[0]) ?? leadLen;
    const lead = leadStyle === 'none' ? null : leadIn(loop, c.kind === 'hole', leadStyle, room);
    if (leadStyle !== 'none' && !lead && room > 0) skippedLeads++;
    const start = lead ? lead.pierce : loop[0];
    moves.push({ type: 'rapid', x: start.x, y: start.y });
    moves.push({ type: 'torch_on' });
    if (lead) moves.push({ ...lead.move, f: feed });
    for (let i = 1; i < loop.length; i++) moves.push({ type: 'feed', x: loop[i].x, y: loop[i].y, f: feed });
    moves.push({ type: 'feed', x: loop[0].x, y: loop[0].y, f: feed });
    for (const pt of walkAlong(loop, overcut)) moves.push({ type: 'feed', x: pt.x, y: pt.y, f: feed });
    moves.push({ type: 'torch_off' });
  }
  if (shapes.copies) warnings.push(`Ignored ${shapes.copies} duplicate line${shapes.copies === 1 ? '' : 's'} or shape${shapes.copies === 1 ? '' : 's'} drawn on top of another.`);
  if (tight) warnings.push(`${tight} cut${tight === 1 ? '' : 's'} had no clear spot for the lead-in: a neighbouring part is too close. The pierce may mark it. Move the parts apart, or use Nest.`);
  if (nearlyClosed.length) warnings.push(`${nearlyClosed.length} outline${nearlyClosed.length === 1 ? ' has' : 's have'} a gap (${(Math.max(...nearlyClosed) / 25.4).toFixed(3)}in at most), so ${nearlyClosed.length === 1 ? 'it is' : 'they are'} cut on the line with no kerf. Close the gap in the drawing.`);
  if (dots) warnings.push(`${dots} dot${dots === 1 ? '' : 's'} or zero-length line${dots === 1 ? '' : 's'} in the drawing — pierced in place (a drill mark); delete ${dots === 1 ? 'it' : 'them'} from the drawing if not wanted.`);
  if (skippedLeads) warnings.push(`${skippedLeads} cut${skippedLeads === 1 ? '' : 's'} too small for a lead-in — pierced on the path.`);

  return { moves, warnings, contours };
}

/**
 * The outside cut of a part outline as a Plasma Cut with these params makes
 * it (no leadAt yet): where it starts and the lead-in's path from the pierce,
 * arcs as points. For the nester, which keeps room for it. outline: closed
 * points, no closing point. params: { kerf, leadInStyle, leadInLength } (mm).
 * The lead goes at the middle of the outside straight edge (one on the
 * part's convex hull, not in a notch) where it adds least to the part's
 * box — the end of a long plate rather than its side — so it costs the
 * least room on the sheet (ties: the longest edge).
 * Returns { start, pierce, leadPts } or null if the kerf doesn't fit.
 */
export function outsideLead(outline, params = {}) {
  let loop = stripClose([...outline]);
  if (loop.length < 3) return null;
  if (isClockwise(loop)) loop = [...loop].reverse();
  const [path] = kerfPaths(loop, false, Math.max(0, params.kerf ?? 1.143));
  if (!path) return null;
  const style = params.leadInStyle === 'line' ? 'line' : params.leadInStyle === 'none' ? 'none' : 'arc';
  const length = Math.max(0, params.leadInLength ?? 3.556);
  if (style === 'none') return leadAlong(startOnLongestSegment(path), style, length);
  const box = pts => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of pts) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
    return (maxX - minX) * (maxY - minY);
  };
  const base = box(path);
  const lens = path.map((q, i) => dist(q, path[(i + 1) % path.length]));
  const longest = Math.max(...lens);
  const full = style === 'line' ? length : length * Math.SQRT2; // pierce to start, unshrunk
  let best = null;
  for (let i = 0; i < path.length; i++) {
    const isLongest = lens[i] >= longest - 1e-9;
    if (!isLongest && lens[i] < 2 * length) continue; // too short for the lead, or an arc's chord
    const a = path[i], b = path[(i + 1) % path.length];
    // Outside edges only: a lead in a notch would fill room another part could use.
    const tol = 1e-3 * lens[i];
    const side = q => (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
    if (!isLongest && path.some(q => side(q) < -tol) && path.some(q => side(q) > tol)) continue;
    const cut = [{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ...path.slice(i + 1), ...path.slice(0, i + 1)];
    const res = leadAlong(cut, style, length);
    const short = dist(res.pierce, res.start) < full * 0.99; // only a shortened lead fits here
    if (short && !isLongest) continue;
    // A full-length lead beats a shortened one, then the smaller box wins.
    const cost = (short ? 1e12 : 0) + box([...path, ...res.leadPts]) - base;
    if (!best || cost < best.cost - 1e-6 || (cost < best.cost + 1e-6 && lens[i] > best.len)) best = { res, cost, len: lens[i] };
  }
  return best.res;
}

/** outsideLead's lead for a cut starting at cut[0]. */
function leadAlong(cut, style, length) {
  const lead = style === 'none' ? null : leadIn(cut, false, style, length);
  const start = cut[0];
  if (!lead) return { start, pierce: start, leadPts: [start] };
  if (lead.move.type === 'feed') return { start, pierce: lead.pierce, leadPts: [lead.pierce, start] };
  // Arc: counter-clockwise from the pierce to the start around C = pierce + (i, j).
  const C = { x: lead.pierce.x + lead.move.i, y: lead.pierce.y + lead.move.j };
  const R = dist(C, start);
  const a0 = Math.atan2(lead.pierce.y - C.y, lead.pierce.x - C.x);
  let a1 = Math.atan2(start.y - C.y, start.x - C.x);
  while (a1 < a0) a1 += 2 * Math.PI;
  const n = 8;
  const leadPts = Array.from({ length: n + 1 }, (_, k) => {
    const a = a0 + ((a1 - a0) * k) / n;
    return { x: C.x + R * Math.cos(a), y: C.y + R * Math.sin(a) };
  });
  return { start, pierce: lead.pierce, leadPts };
}

// V-Carve engine
//
// One pass, no step-downs: the V-bit rides the centerline of each stroke and Z
// follows the local width, so the bit always just touches both walls. It rises
// to the surface in every sharp corner.
//
// How it works
//  1. The outline is sampled finely (extra fine near sharp corners).
//  2. The Voronoi diagram of those samples (dual of a Delaunay triangulation)
//     contains the centerline. Every Voronoi edge knows the two outline points
//     it sits between.
//  3. An edge is centerline only if dropping it would leave material uncut:
//     compare the outline length between its two points with the circle the bit
//     would cut there. The difference IS the missed material, in mm. Facets of
//     a smooth curve score ~0 and disappear; real corners stay. No branch-length
//     or angle guessing.
//  4. Points are nudged to be exactly equidistant from the walls, and corner
//     branches are run out to the corner point itself at Z = top.
//  5. Where the shape is wider than the bit can reach, the bit follows the wall
//     at full depth instead of the centerline, and the flat middle is cleared.
//
// Everything is double precision in mm. (Don't go back to JSPoly for this: it
// rounds its input to whole numbers, i.e. to the nearest mm.)

import Delaunator from 'delaunator';
import ClipperLib from 'clipper-lib';
import { neighbours, startable, containsTest } from './clearing';

const MISS_TOL = 0.01;      // mm of outline a dropped branch may leave uncut
const CORNER_DEG = 8;       // turn that counts as a corner a branch can run out to
const CLIPPER_SCALE = 10000;
const MAX_SAMPLES = 80000;

const hyp = Math.hypot;

// ── Outline ──────────────────────────────────────────────────────────────────

// Cleans loops, and gives each one cumulative lengths and corner angles.
function prepareLoops(rawLoops) {
  const loops = [];
  for (const raw of rawLoops) {
    const pts = [];
    for (const p of raw) {
      const q = pts[pts.length - 1];
      if (!q || hyp(p.x - q.x, p.y - q.y) > 1e-5) pts.push({ x: p.x, y: p.y });
    }
    while (pts.length > 1 && hyp(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= 1e-5) pts.pop();
    const n = pts.length;
    if (n < 3) continue;
    const cum = [0];
    for (let i = 0; i < n; i++) cum.push(cum[i] + hyp(pts[(i + 1) % n].x - pts[i].x, pts[(i + 1) % n].y - pts[i].y));
    const turn = pts.map((p, i) => {
      const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
      const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
      return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) * 180 / Math.PI;
    });
    loops.push({ pts, cum, turn, len: cum[n] });
  }
  return loops;
}

// Samples along each loop. Spacing shrinks toward corners, and is mirrored
// about them, so corner branches come out straight and reach nearly to the tip.
function sampleLoops(loops) {
  const total = loops.reduce((s, l) => s + l.len, 0);
  const base = Math.max(0.1, total / (MAX_SAMPLES * 0.6));
  const sites = [];
  loops.forEach((loop, li) => {
    const { pts, cum, turn } = loop, n = pts.length;
    // Break the loop at corners; each run between corners is sampled symmetrically.
    const corners = [];
    for (let i = 0; i < n; i++) if (turn[i] > CORNER_DEG) corners.push(cum[i]);
    if (!corners.length) corners.push(0);
    const smooth = corners.length === 1 && turn[0] <= CORNER_DEG;
    const at = [];
    for (let c = 0; c < corners.length; c++) {
      const s0 = corners[c];
      const s1 = c + 1 < corners.length ? corners[c + 1] : corners[0] + loop.len;
      const run = s1 - s0;
      at.push(s0);
      if (smooth) {
        const k = Math.max(8, Math.ceil(run / base));
        for (let i = 1; i < k; i++) at.push(s0 + run * i / k);
        continue;
      }
      const half = [];
      let d = 0, step = Math.min(0.01, run / 8);
      while (d + step < run / 2) { d += step; half.push(d); step = Math.min(base, step * 1.25); }
      for (const h of half) at.push(s0 + h);
      if (run / 2 - (half[half.length - 1] ?? 0) > 1e-4) at.push(s0 + run / 2);
      for (let i = half.length - 1; i >= 0; i--) at.push(s1 - half[i]);
    }
    let seg = 0;
    for (const s of at) {
      const w = s >= loop.len ? s - loop.len : s;
      if (w < cum[seg]) seg = 0;
      while (seg < n - 1 && cum[seg + 1] <= w) seg++;
      const a = pts[seg], b = pts[(seg + 1) % n], t = (w - cum[seg]) / (cum[seg + 1] - cum[seg]);
      sites.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, loop: li, s: w, seg });
    }
  });
  return sites;
}

// Even-odd inside test and nearest-wall distance, both sped up with a grid.
function buildWallIndex(loops) {
  const segs = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  loops.forEach(({ pts }) => pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    segs.push([a.x, a.y, b.x, b.y]);
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
  }));
  const cell = Math.max(hyp(maxX - minX, maxY - minY) / 200, 0.25);
  const nx = Math.floor((maxX - minX) / cell) + 1, ny = Math.floor((maxY - minY) / cell) + 1;
  const cells = Array.from({ length: nx * ny }, () => []);
  const rows = Array.from({ length: ny }, () => []);
  const col = x => Math.max(0, Math.min(nx - 1, Math.floor((x - minX) / cell)));
  const row = y => Math.max(0, Math.min(ny - 1, Math.floor((y - minY) / cell)));
  segs.forEach((s, i) => {
    const c0 = col(Math.min(s[0], s[2])), c1 = col(Math.max(s[0], s[2]));
    const r0 = row(Math.min(s[1], s[3])), r1 = row(Math.max(s[1], s[3]));
    for (let r = r0; r <= r1; r++) { rows[r].push(i); for (let c = c0; c <= c1; c++) cells[r * nx + c].push(i); }
  });
  const inside = (x, y) => {
    if (x < minX || x > maxX || y < minY || y > maxY) return false;
    let odd = false;
    for (const i of rows[row(y)]) {
      const s = segs[i];
      if ((s[1] > y) !== (s[3] > y) && x < (s[2] - s[0]) * (y - s[1]) / (s[3] - s[1]) + s[0]) odd = !odd;
    }
    return odd;
  };
  const segDist = (i, x, y) => {
    const s = segs[i], dx = s[2] - s[0], dy = s[3] - s[1];
    const t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / (dx * dx + dy * dy)));
    return hyp(s[0] + t * dx - x, s[1] + t * dy - y);
  };
  const dist = (x, y) => {
    const c = col(x), r = row(y);
    let best = Infinity;
    for (let k = 0; k <= Math.max(nx, ny); k++) {
      if (best <= (k - 1) * cell) break;
      for (let j = r - k; j <= r + k; j++) {
        if (j < 0 || j >= ny) continue;
        const edge = j === r - k || j === r + k;
        for (let i = c - k; i <= c + k; i += edge || k === 0 ? 1 : 2 * k) {
          if (i < 0 || i >= nx) continue;
          for (const q of cells[j * nx + i]) best = Math.min(best, segDist(q, x, y));
        }
      }
    }
    return best;
  };
  return { inside, dist };
}

// ── Centerline ───────────────────────────────────────────────────────────────

// Nearest point on the outline close to a given sample.
function footNear(loop, seg, x, y, reach) {
  const { pts, cum } = loop, n = pts.length;
  let best = null;
  const test = i => {
    const a = pts[i], b = pts[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    const fx = a.x + t * dx, fy = a.y + t * dy, d = hyp(x - fx, y - fy);
    if (!best || d < best.d) best = { x: fx, y: fy, d };
  };
  test(seg);
  for (let i = seg, l = 0, k = 0; l < reach && k < n; k++) { i = (i + 1) % n; test(i); l += cum[i + 1] - cum[i]; }
  for (let i = seg, l = 0, k = 0; l < reach && k < n; k++) { i = (i - 1 + n) % n; test(i); l += cum[i + 1] - cum[i]; }
  return best;
}

// Moves a node until it is equally far from its two (or three) walls.
function centerNode(node, sites, loops) {
  const x0 = node.x, y0 = node.y;
  let x = x0, y = y0, r = node.r;
  for (let it = 0; it < 6; it++) {
    const f = node.sites.map(i => footNear(loops[sites[i].loop], sites[i].seg, x, y, 0.4));
    if (f.some(q => q.d < 1e-9)) return;
    const g = f.map(q => ({ x: (x - q.x) / q.d, y: (y - q.y) / q.d }));
    const a = g[0].x - g[1].x, b = g[0].y - g[1].y, e = f[1].d - f[0].d;
    let dx, dy;
    if (f.length === 3) {
      const c = g[0].x - g[2].x, d = g[0].y - g[2].y, h = f[2].d - f[0].d, D = a * d - b * c;
      if (Math.abs(D) < 0.05) return;
      dx = (e * d - b * h) / D; dy = (a * h - e * c) / D;
    } else {
      const q = a * a + b * b;
      if (q < 0.01) return;
      dx = e * a / q; dy = e * b / q;
    }
    x += dx; y += dy;
    if (hyp(x - x0, y - y0) > 0.15) return;   // not a clean case: keep the Voronoi point
    r = Math.min(...f.map(q => q.d));
    if (hyp(dx, dy) < 1e-6) break;
  }
  node.x = x; node.y = y; node.r = r;
}

// Builds the centerline graph: nodes { x, y, r, adj: Set } where r is the
// distance to the walls (half the local width).
export function buildCenterline(rawLoops) {
  const loops = prepareLoops(rawLoops);
  if (!loops.length) return { nodes: [], loops, walls: null };
  const walls = buildWallIndex(loops);
  const sites = sampleLoops(loops);
  const { triangles: T, halfedges: H } = Delaunator.from(sites, p => p.x, p => p.y);

  const nT = T.length / 3;
  const cc = new Array(nT);
  for (let t = 0; t < nT; t++) {
    const a = sites[T[3 * t]], b = sites[T[3 * t + 1]], c = sites[T[3 * t + 2]];
    const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
    const D = 2 * (bx * cy - by * cx), bl = bx * bx + by * by, cl = cx * cx + cy * cy;
    if (Math.abs(D) < 1e-14) continue;
    const ux = (cy * bl - by * cl) / D, uy = (bx * cl - cx * bl) / D;
    if (walls.inside(a.x + ux, a.y + uy)) cc[t] = { x: a.x + ux, y: a.y + uy, r: hyp(ux, uy), adj: new Set(), pairs: [], tri: t };
  }

  // Outline left uncut if the branch through this edge were dropped (mm).
  const missed = (p, q, r) => {
    if (p.loop !== q.loop) return Infinity;
    const L = Math.abs(p.s - q.s), len = loops[p.loop].len;
    const chord = hyp(p.x - q.x, p.y - q.y);
    return Math.min(L, len - L) - 2 * r * Math.asin(Math.min(1, chord / (2 * r)));
  };

  // Every solid piece keeps at least its deepest point, so round dots (whose
  // centerline is a single point) still get cut.
  const parent = cc.map((_, i) => i);
  const find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };

  const links = [];
  for (let e = 0; e < T.length; e++) {
    const o = H[e];
    if (o < e) continue;
    const t1 = Math.floor(e / 3), t2 = Math.floor(o / 3);
    const n1 = cc[t1], n2 = cc[t2];
    if (!n1 || !n2) continue;
    const pi = T[e], qi = T[e % 3 === 2 ? e - 2 : e + 1];
    const p = sites[pi], q = sites[qi];
    parent[find(t1)] = find(t2);
    if (missed(p, q, Math.min(n1.r, n2.r)) < MISS_TOL) continue;
    n1.adj.add(n2); n2.adj.add(n1);
    links.push([n1, n2, [pi, qi]]);
    n1.pairs.push([pi, qi]); n2.pairs.push([pi, qi]);
  }

  let nodes = cc.filter(n => n && n.adj.size);
  const covered = new Set(nodes.map(n => find(n.tri)));
  const deepest = new Map();
  for (const n of cc) {
    if (!n) continue;
    const k = find(n.tri);
    if (covered.has(k)) continue;
    if (!deepest.has(k) || deepest.get(k).r < n.r) deepest.set(k, n);
  }

  // Center each node exactly between its walls.
  for (const n of nodes) {
    n.sites = n.adj.size >= 3 ? [T[3 * n.tri], T[3 * n.tri + 1], T[3 * n.tri + 2]] : n.pairs[0];
    centerNode(n, sites, loops);
  }
  for (const n of deepest.values()) { n.r = Math.min(n.r, walls.dist(n.x, n.y)); n.dot = true; nodes.push(n); }

  // Between two inside corners the width changes along a curve, not a straight
  // line. Add points there, or the bit would cut too deep between nodes.
  const split = (a, b, pair, level) => {
    const len = hyp(b.x - a.x, b.y - a.y);
    if (len < 0.02 || level > 12) return;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: (a.r + b.r) / 2, sites: pair, adj: new Set(), pairs: [] };
    const guess = m.r, mx = m.x, my = m.y;
    centerNode(m, sites, loops);
    m.r = Math.min(m.r, walls.dist(m.x, m.y));
    if (Math.abs(m.r - guess) < 0.002 && hyp(m.x - mx, m.y - my) < 0.002 && len < 2) return;
    a.adj.delete(b); b.adj.delete(a);
    a.adj.add(m); m.adj.add(a); m.adj.add(b); b.adj.add(m);
    nodes.push(m);
    split(a, m, pair, level + 1); split(m, b, pair, level + 1);
  };
  for (const [a, b, pair] of links) split(a, b, pair, 0);

  // Merge nodes that sit on top of each other (symmetrical junctions).
  const queue = [...nodes];
  const gone = new Set();
  for (const n of queue) {
    if (gone.has(n)) continue;
    let again = true;
    while (again) {
      again = false;
      for (const m of n.adj) {
        if (m === n || hyp(m.x - n.x, m.y - n.y) > 1e-3) continue;
        n.r = Math.min(n.r, m.r);
        for (const k of m.adj) { k.adj.delete(m); if (k !== n) { k.adj.add(n); n.adj.add(k); } }
        n.adj.delete(m); m.adj.clear(); gone.add(m); again = true;
        break;
      }
    }
  }
  nodes = nodes.filter(n => !gone.has(n));   // one left with no neighbours is a round dot

  // Run every corner branch out to the corner point.
  for (const leaf of [...nodes]) {
    if (leaf.adj.size !== 1 || !leaf.pairs.length) continue;
    const [p, q] = leaf.pairs[0].map(i => sites[i]);
    if (p.loop !== q.loop) continue;
    const loop = loops[p.loop], n = loop.pts.length;
    let lo = Math.min(p.s, q.s), hi = Math.max(p.s, q.s);
    if (hi - lo > loop.len / 2) [lo, hi] = [hi, lo + loop.len];
    let corner = -1;
    for (let i = 0; i < n; i++) {
      const s = loop.cum[i] < lo ? loop.cum[i] + loop.len : loop.cum[i];
      if (s >= lo && s <= hi && loop.turn[i] > CORNER_DEG && (corner < 0 || loop.turn[i] > loop.turn[corner])) corner = i;
    }
    if (corner < 0) continue;
    const c = loop.pts[corner], d = hyp(c.x - leaf.x, c.y - leaf.y);
    if (d < 1e-6 || d > 6 * leaf.r) continue;
    const steps = Math.max(1, Math.min(20, Math.ceil(d / 0.2)));
    let last = leaf;
    for (let k = 1; k <= steps; k++) {
      const x = leaf.x + (c.x - leaf.x) * k / steps, y = leaf.y + (c.y - leaf.y) * k / steps;
      const m = { x, y, r: k === steps ? 0 : walls.dist(x, y), adj: new Set([last]), pairs: [] };
      last.adj.add(m); nodes.push(m); last = m;
    }
  }
  return { nodes, loops, walls };
}

// ── Depth limit ──────────────────────────────────────────────────────────────

// Keeps only the part of the graph where lo <= r <= hi, cutting edges exactly
// at the limit. Below lo a flat tip does not fit; above hi the bit can't reach.
// With keepDeep, the too-wide part stays in, held at the limit.
export function trimGraph(nodes, lo, hi, keepDeep) {
  const ok = n => n.r >= lo - 1e-9 && n.r <= hi + 1e-9;
  const out = [];
  for (const n of nodes) {
    if (!ok(n)) continue;
    for (const m of [...n.adj]) {
      if (ok(m)) continue;
      const lim = m.r > hi ? hi : lo, t = (lim - n.r) / (m.r - n.r);
      n.adj.delete(m);
      if (t < 1e-6) {
        if (keepDeep && m.r > hi) n.adj.add(m);
        continue;
      }
      const k = { x: n.x + (m.x - n.x) * t, y: n.y + (m.y - n.y) * t, r: lim, adj: new Set([n]) };
      n.adj.add(k); out.push(k);
      if (keepDeep && m.r > hi) { m.adj.delete(n); m.adj.add(k); k.adj.add(m); }
    }
    out.push(n);
  }
  if (keepDeep) for (const n of nodes) if (n.r > hi + 1e-9) {
    for (const m of [...n.adj]) if (m.r < lo - 1e-9) n.adj.delete(m);
    out.push(n);
  }
  for (const n of out) n.r = Math.min(n.r, hi);
  return out;
}

function toPaths(loops) {
  return loops.map(l => l.pts.map(p => ({ X: Math.round(p.x * CLIPPER_SCALE), Y: Math.round(p.y * CLIPPER_SCALE) })));
}

function inset(paths, d) {
  const co = new ClipperLib.ClipperOffset(2, 0.002 * CLIPPER_SCALE);
  co.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const sol = new ClipperLib.Paths();
  co.Execute(sol, -d * CLIPPER_SCALE);
  return sol;
}

const fromPath = path => path.map(p => ({ x: p.X / CLIPPER_SCALE, y: p.Y / CLIPPER_SCALE }));

// ── Route ────────────────────────────────────────────────────────────────────

// Drops points that change neither the path nor the depth by more than tol.
function simplify3(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b], dx = B.x - A.x, dy = B.y - A.y, dr = B.r - A.r;
    const L = dx * dx + dy * dy + dr * dr;
    let worst = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const P = pts[i];
      const t = L < 1e-18 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy + (P.r - A.r) * dr) / L));
      const d = hyp(P.x - A.x - t * dx, P.y - A.y - t * dy, P.r - A.r - t * dr);
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Turns the graph into continuous cuts. Short dead ends are cut out and back so
// the bit stays down; it lifts only when getting to the next uncut part along
// already-cut groove would be longer than maxBacktrack.
export function routeGraph(nodes, maxBacktrack, tol) {
  const knots = nodes.filter(n => n.adj.size !== 2);
  const chains = [];
  const used = new Set();
  const id = new Map(nodes.map((n, i) => [n, i]));
  const key = (a, b) => { const i = id.get(a), j = id.get(b); return i < j ? i * nodes.length + j : j * nodes.length + i; };
  const walk = (start, next) => {
    const pts = [start];
    let prev = start, cur = next;
    for (;;) {
      pts.push(cur); used.add(key(prev, cur));
      if (cur === start || cur.adj.size !== 2) break;
      const [a, b] = cur.adj;
      const nx = a === prev ? b : a;
      prev = cur; cur = nx;
    }
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += hyp(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    chains.push({ a: start, b: cur, pts: simplify3(pts, tol), len, done: false });
  };
  for (const k of knots) for (const m of k.adj) if (!used.has(key(k, m))) walk(k, m);
  for (const n of nodes) for (const m of n.adj) if (!used.has(key(n, m))) walk(n, m);

  const at = new Map();
  for (const c of chains) for (const n of new Set([c.a, c.b])) { if (!at.has(n)) at.set(n, []); at.get(n).push(c); }
  const cuts = nodes.filter(n => !n.adj.size).map(n => [n]);
  const open = n => at.get(n).filter(c => !c.done);
  const other = (c, n) => (c.a === n ? c.b : c.a);
  const from = (c, n) => (c.a === n ? c.pts : [...c.pts].reverse());

  // Nearest place along cut groove that still has something to cut.
  const wayBack = start => {
    const best = new Map([[start, { d: 0 }]]);
    const todo = [start];
    let goal = null;
    while (todo.length) {
      todo.sort((p, q) => best.get(q).d - best.get(p).d);
      const n = todo.pop(), d = best.get(n).d;
      if (d > maxBacktrack) break;
      if (open(n).length) { goal = n; break; }
      for (const c of at.get(n)) {
        if (!c.done) continue;
        const m = other(c, n), nd = d + c.len;
        if (!best.has(m)) todo.push(m); else if (best.get(m).d <= nd) continue;
        best.set(m, { d: nd, prev: n, c });
      }
    }
    if (!goal) return null;
    const steps = [];
    for (let n = goal; n !== start; n = best.get(n).prev) steps.unshift({ c: best.get(n).c, n: best.get(n).prev });
    return { goal, steps };
  };

  let pos = null;
  const left = new Set(chains);
  while (left.size) {
    // Start at a dead end if there is one: it is usually a corner tip at Z = top.
    let start = null, bd = Infinity;
    for (const c of left) for (const n of [c.a, c.b]) {
      const tip = at.get(n).length === 1 && c.a !== c.b;
      const d = (pos ? hyp(n.x - pos.x, n.y - pos.y) : n.x - n.y * 0.001) + (tip ? 0 : 1000);
      if (d < bd) { bd = d; start = n; }
    }
    const cut = [start];
    let n = start;
    for (;;) {
      const next = open(n);
      if (next.length) {
        // Short dead ends first; leave by the longest way.
        const rank = c => (at.get(other(c, n)).length === 1 ? 0 : 1e6) + c.len;
        next.sort((p, q) => rank(p) - rank(q));
        const c = next[0];
        for (const p of from(c, n).slice(1)) cut.push(p);
        c.done = true; left.delete(c); n = other(c, n);
        continue;
      }
      const back = left.size ? wayBack(n) : null;
      if (!back) break;
      for (const s of back.steps) for (const p of from(s.c, s.n).slice(1)) cut.push(p);
      n = back.goal;
    }
    cuts.push(cut);
    pos = n;
  }
  return cuts;
}

const SLIDE = 12; // mm: farther than this, lifting is quicker
const least = list => list.reduce((m, v) => (v < m ? v : m), Infinity);

// ── Operation ────────────────────────────────────────────────────────────────

/** The bit's shape and how deep it goes: maxR = center to wall at full depth. */
export function vBit(p) {
  const tan = Math.tan(Math.max(1, Math.min(89, p.halfAngle ?? 15)) * Math.PI / 180);
  const tipR = Math.max(0, (p.tipDiameter ?? 0) / 2);
  const wanted = Math.abs(p.maxDepth ?? 15);
  const reach = Math.max(0, ((p.toolDiameter || 6.35) / 2 - tipR) / tan);
  const depth = Math.min(wanted, reach);
  return { tan, tipR, wanted, reach, depth, maxR: tipR + depth * tan };
}

/**
 * loops: closed outlines [[{x,y},…],…] in mm. Nesting is automatic: a loop
 * inside another is an island, a loop inside that is solid again, and so on.
 *
 * own: { rings: [pts], step, until } when end mills clear the flats. The bit then cuts
 * the walls, corners and these rings (the spots the end mills can't reach).
 */
export function vcarveLoops(loops0, p, own = null) {
  const moves = [], warnings = [];
  const topZ = p.topZ ?? 0, safeZ = p.safeZ ?? 25;
  const feed = p.feedRate ?? 1500, plunge = p.plungeRate ?? 300;
  const { tan, tipR, wanted, reach, depth, maxR } = vBit(p);
  if (depth <= 0) return { moves, warnings: ['V-Carve: the bit has no usable cutting depth. Check tool diameter, tip diameter and max depth.'] };

  const { nodes, loops } = buildCenterline(loops0);
  if (!nodes.length) return { moves, warnings: ['V-Carve: no closed shapes to carve in this selection'] };

  const zAt = r => topZ - Math.max(0, Math.min(depth, (r - tipR) / tan));
  const widest = nodes.reduce((m, n) => Math.max(m, n.r), 0);
  const cuts = [];
  let ground = null; // where the bit may be at full depth
  const flatStep = own ? own.step : Math.max(0.05, p.flatStepover ?? 0.5);

  if (widest > maxR + 1e-6) {
    const outline = ClipperLib.Clipper.SimplifyPolygons(toPaths(loops), ClipperLib.PolyFillType.pftEvenOdd);
    const wall = inset(outline, maxR);
    ground = inset(outline, maxR - 0.005);
    const step = flatStep;
    if (own) cuts.push(...own.rings.map(pts => ({ flat: true, pts })));
    else if (p.clearFlats ?? true) {
      const rings = [];
      for (let d = maxR + step, k = 0; k < 5000; d += step, k++) {
        const ring = inset(outline, d);
        if (!ring.length) break;
        rings.push(...ring);
      }
      rings.reverse();   // middle outwards, wall pass last
      cuts.push(...rings.map(r => ({ flat: true, pts: fromPath(r) })));
      const ridge = Math.max(0, step / 2 - tipR) / tan;
      if (ridge > 0.05) warnings.push(`V-Carve: flat areas are cleared with the V-bit at ${step.toFixed(2)} mm stepover, which leaves ridges about ${ridge.toFixed(2)} mm high. Use a smaller stepover, or set Clear With to End mills.`);
    } else {
      warnings.push('V-Carve: parts of this shape are wider than the bit can reach. Walls are cut, but the flat middle still needs a pocket pass.');
    }
    if (wanted > reach + 1e-6) warnings.push(`V-Carve: this bit runs out of cutting edge at ${reach.toFixed(2)} mm deep, so wide areas are cut flat at that depth instead of ${wanted.toFixed(2)} mm.`);
    cuts.push(...wall.map(r => ({ flat: true, pts: fromPath(r) })));
  }

  // Over cleared flats the centerline carries on at floor depth: it takes out the
  // ridges where the rings turn a corner, and saves lifts between branches.
  const flatsToo = !own && (p.clearFlats ?? true);
  // With end mills it goes on only until the end mill has room, past the ridges in corners.
  const kept = trimGraph(nodes, tipR, own ? Math.max(maxR, own.until) : maxR, flatsToo);
  if (tipR > 0 && !kept.length && !cuts.length) warnings.push('V-Carve: every part of this shape is narrower than the bit tip');
  const lines = routeGraph(kept, p.maxBacktrack ?? 40, 0.005);
  cuts.push(...lines.map(pts => ({ pts })));

  // Flat rings first, then the walls and centerlines, each going to the nearest next.
  let at = null;
  const lift = () => { if (at) moves.push({ type: 'rapid', z: safeZ }); at = null; };
  const emit = (pts, z) => {
    const go = q => ({ x: q.x, y: q.y, z: z ?? zAt(q.r) });
    const a = go(pts[0]);
    lift();
    moves.push({ type: 'rapid', x: a.x, y: a.y, z: safeZ });
    moves.push({ type: 'feed', ...a, f: plunge });
    for (let i = 1; i < pts.length; i++) moves.push({ type: 'feed', ...go(pts[i]), f: feed });
    at = pts[pts.length - 1];
  };
  const floor = topZ - depth;
  // Nearest point on a closed ring, so passes can slide straight across.
  const nearestOn = (ring, q) => {
    let best = { d: Infinity };
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const d = hyp(a.x + t * dx - q.x, a.y + t * dy - q.y);
      if (d < best.d) best = { d, i, x: a.x + t * dx, y: a.y + t * dy };
    });
    return best;
  };
  const flats = cuts.filter(c => c.flat).map((c, id) => {
    const xs = c.pts.map(q => q.x), ys = c.pts.map(q => q.y);
    return { id, pts: c.pts, closed: true, x0: least(xs), x1: -least(xs.map(v => -v)), y0: least(ys), y1: -least(ys.map(v => -v)) };
  });
  const near = neighbours(flats, flatStep * 1.001), order = startable(near), waiting = new Set(flats);
  // Close by, with flat floor all the way: going across is quicker than lifting.
  const onFloor = ground ? containsTest(ground) : () => false;
  const across = (a, b) => {
    const d = hyp(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(d / 0.1));
    if (d > SLIDE) return false;
    for (let i = 0; i <= n; i++) if (!onFloor(a.x + (b.x - a.x) * i / n, a.y + (b.y - a.y) * i / n)) return false;
    return true;
  };
  let last = null;
  while (waiting.size) {
    let r = null, hit = { d: Infinity };
    if (last) for (const n of near[last.id]) if (waiting.has(flats[n])) { const h = nearestOn(flats[n].pts, at); if (h.d < hit.d) { hit = h; r = flats[n]; } }
    const beside = hit.d <= flatStep * 1.001;
    if (!beside) {
      r = null; hit = { d: Infinity };
      const from = at ?? flats[0].pts[0];
      for (const c of waiting) {
        if (!order.ready(c.id) || hyp(Math.max(c.x0 - from.x, 0, from.x - c.x1), Math.max(c.y0 - from.y, 0, from.y - c.y1)) >= hit.d) continue;
        const h = nearestOn(c.pts, from);
        if (h.d < hit.d) { hit = h; r = c; }
      }
    }
    waiting.delete(r); order.done(r.id); last = r;
    const s = { x: hit.x, y: hit.y };
    const ring = [s, ...r.pts.slice(hit.i + 1), ...r.pts.slice(0, hit.i + 1), s];
    // One stepover apart: everything between is flat floor, so stay down.
    if (at && (beside || across(at, s))) {
      for (const q of ring) moves.push({ type: 'feed', x: q.x, y: q.y, z: floor, f: feed });
      at = s;
    } else emit(ring, floor);
  }
  const rest = cuts.filter(c => !c.flat);
  // Lines can be cut from either end; r of a point is its distance to the wall.
  const deep = q => (q.r ?? maxR) >= maxR - 1e-6;
  let here = at;
  while (rest.length) {
    let bi = 0, bd = Infinity, flip = false;
    rest.forEach((c, i) => {
      const a = c.pts[0], b = c.pts[c.pts.length - 1];
      const da = here ? hyp(a.x - here.x, a.y - here.y) : a.x, db = here ? hyp(b.x - here.x, b.y - here.y) : b.x;
      if (da < bd) { bd = da; bi = i; flip = false; }
      if (db < bd) { bd = db; bi = i; flip = true; }
    });
    const [c] = rest.splice(bi, 1), pts = flip ? [...c.pts].reverse() : c.pts;
    if (at && deep(at) && deep(pts[0]) && across(at, pts[0])) {
      for (const q of pts) moves.push({ type: 'feed', x: q.x, y: q.y, z: zAt(q.r), f: feed });
      at = pts[pts.length - 1];
    } else emit(pts);
    here = at;
  }
  lift();
  if (!moves.length) warnings.push('V-Carve: nothing to cut with these settings');
  return { moves, warnings };
}

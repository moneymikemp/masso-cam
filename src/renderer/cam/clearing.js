// Shared 2D clearing engine for pockets, adaptive, tapered and text clearing.
//
// Everything works on a "region": every closed outline of the selection taken
// together, even-odd, so islands, islands with pockets in them, and separate
// shapes all come out right without sorting them by size.
//
// Safety rule: the tool only moves sideways below the stock top at feed rate,
// and only inside the area it is allowed to be in. Rapids happen at safe Z.
//
// "Climb" = material on the right of the direction of travel (spindle M3).

import ClipperLib from 'clipper-lib';

const S = 10000;
const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType, Paths, PolyTree } = ClipperLib;
const hyp = Math.hypot;

const toPath = pts => pts.map(p => ({ X: Math.round(p.x * S), Y: Math.round(p.y * S) }));
export const fromPath = path => path.map(p => ({ x: p.X / S, y: p.Y / S }));

// Outlines → region. Outer edges run CCW, holes CW.
export function toRegion(loops) {
  return Clipper.SimplifyPolygons(loops.map(toPath), PolyFillType.pftEvenOdd);
}

// Shrink a region by d (negative grows it). Corners stay sharp going in and
// are rolled around going out, as a round tool would.
export function insetRegion(region, d) {
  if (Math.abs(d) < 1e-9) return region;
  const co = new ClipperOffset(2, 0.005 * S);
  co.AddPaths(region, JoinType.jtRound, EndType.etClosedPolygon);
  const out = new Paths();
  co.Execute(out, -d * S);
  return out;
}

function combine(type, a, b) {
  const c = new Clipper(), out = new Paths();
  c.AddPaths(a, PolyType.ptSubject, true);
  if (b.length) c.AddPaths(b, PolyType.ptClip, true);
  c.Execute(type, out, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return out;
}
export const subtractRegion = (a, b) => combine(ClipType.ctDifference, a, b);
export const intersectRegion = (a, b) => combine(ClipType.ctIntersection, a, b);
export const regionArea = r => Math.abs(r.reduce((s, p) => s + Clipper.Area(p), 0)) / (S * S);

// What a round tool of radius r cuts when its center can go anywhere in `centers`.
export const sweptRegion = (centers, r) => insetRegion(centers, -r);

export function regionContains(region, x, y) {
  let odd = false;
  const X = x * S, Y = y * S;
  for (const p of region) {
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i].Y > Y) !== (p[j].Y > Y) && X < (p[j].X - p[i].X) * (Y - p[i].Y) / (p[j].Y - p[i].Y) + p[i].X) odd = !odd;
    }
  }
  return odd;
}

// Same test for many points: edges are sorted into bands of Y once.
export function containsTest(region) {
  let lo = Infinity, hi = -Infinity, count = 0;
  for (const p of region) for (const q of p) { lo = Math.min(lo, q.Y); hi = Math.max(hi, q.Y); count++; }
  if (!count) return () => false;
  const n = Math.max(1, Math.min(4000, Math.ceil(count / 4))), size = Math.max(1, (hi - lo + 1) / n);
  const bands = Array.from({ length: n }, () => []);
  for (const p of region) for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j];
    if (a.Y === b.Y) continue;
    const k1 = Math.floor((Math.max(a.Y, b.Y) - lo) / size);
    for (let k = Math.floor((Math.min(a.Y, b.Y) - lo) / size); k <= k1; k++) bands[k].push(a, b);
  }
  return (x, y) => {
    const X = x * S, Y = y * S;
    if (Y < lo || Y > hi) return false;
    const e = bands[Math.floor((Y - lo) / size)];
    let odd = false;
    for (let i = 0; i < e.length; i += 2) {
      const a = e[i], b = e[i + 1];
      if ((a.Y > Y) !== (b.Y > Y) && X < (b.X - a.X) * (Y - a.Y) / (b.Y - a.Y) + a.X) odd = !odd;
    }
    return odd;
  };
}

// ── Passes ───────────────────────────────────────────────────────────────────
// A pass is { pts, closed }. Closed passes don't repeat their first point.

// Drops points of a loop that are within tol of the line without them.
export function thin(pts, tol) {
  const n = pts.length;
  if (n < 5) return pts;
  let far = 0, fd = 0;
  for (let i = 1; i < n; i++) { const d = hyp(pts[i].x - pts[0].x, pts[i].y - pts[0].y); if (d > fd) { fd = d; far = i; } }
  const at = i => pts[i % n], keep = new Set([0, far]), stack = [[0, far], [far, n]];
  while (stack.length) {
    const [a, b] = stack.pop(), A = at(a), B = at(b), dx = B.x - A.x, dy = B.y - A.y, l2 = dx * dx + dy * dy || 1;
    let w = tol, k = -1;
    for (let i = a + 1; i < b; i++) {
      const P = at(i), t = Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / l2));
      const d = hyp(P.x - A.x - t * dx, P.y - A.y - t * dy);
      if (d > w) { w = d; k = i; }
    }
    if (k > 0) { keep.add(k); stack.push([a, k], [k, b]); }
  }
  return pts.filter((_, i) => keep.has(i));
}

// Rings from the wall inward: the first one IS the wall pass.
export function ringPasses(centers, step, climb = true) {
  const passes = [];
  // Measure from a recent ring, not the original outline: far from the wall the
  // original's detail is long gone but would still cost time in every ring.
  let base = centers, from = 0;
  for (let k = 0; k < 5000; k++) {
    const ring = insetRegion(base, (k - from) * step);
    if (!ring.length) break;
    if (k - from === 4) { base = Clipper.CleanPolygons(ring, 0.003 * S).filter(q => q.length > 2); from = k; }
    for (const p of ring) {
      // The wall pass keeps every point; rings out in the open don't need to.
      const pts = k ? thin(fromPath(p), Math.min(0.02, step * 0.05)) : fromPath(p);
      // CCW outer edges and CW holes both have the wall on their right.
      passes.push({ pts: climb === false ? pts.reverse() : pts, closed: true, level: k });
    }
  }
  return passes;
}

// Only the parts of `passes` needed to cut `need` with a tool of radius r.
export function passesNear(passes, need, r) {
  if (!need.length) return [];
  const zone = insetRegion(need, -r * 0.98);
  const out = [];
  for (const pass of passes) {
    const c = new Clipper(), tree = new PolyTree();
    const path = toPath(pass.closed ? [...pass.pts, pass.pts[0]] : pass.pts);
    c.AddPath(path, PolyType.ptSubject, false);
    c.AddPaths(zone, PolyType.ptClip, true);
    c.Execute(ClipType.ctIntersection, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
    for (const piece of Clipper.OpenPathsFromPolyTree(tree)) {
      const pts = fromPath(piece);
      if (pts.length < 2) continue;
      const first = pts[0], last = pts[pts.length - 1];
      if (pass.closed && pts.length > 3 && hyp(first.x - last.x, first.y - last.y) < 1e-3) out.push({ pts: pts.slice(0, -1), closed: true, level: pass.level });
      else out.push({ pts, closed: false, level: pass.level });
    }
  }
  return out;
}

// ── Walking a path ───────────────────────────────────────────────────────────

// A path you can walk by distance; closed ones wrap around.
export function measured(pts, closed) {
  const n = pts.length, m = closed ? n : n - 1, cum = [0];
  for (let i = 0; i < m; i++) cum.push(cum[i] + hyp(pts[(i + 1) % n].x - pts[i].x, pts[(i + 1) % n].y - pts[i].y));
  const len = cum[m];
  const at = s => {
    let w = closed ? ((s % len) + len) % len : Math.max(0, Math.min(len, s));
    let lo = 0, hi = m;
    while (hi - lo > 1) { const k = (lo + hi) >> 1; if (cum[k] <= w) lo = k; else hi = k; }
    const a = pts[lo], b = pts[(lo + 1) % n], d = cum[lo + 1] - cum[lo];
    const t = d > 0 ? (w - cum[lo]) / d : 0;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  // Distances of the corners strictly between s0 and s1 (s0 < s1).
  const between = (s0, s1) => {
    const out = [];
    if (!(len > 0)) return out;
    const from = closed ? Math.floor(s0 / len) : 0, to = closed ? Math.floor(s1 / len) : 0;
    for (let lap = from; lap <= to; lap++) for (let i = 0; i < (closed ? m : m + 1); i++) {
      const s = lap * len + cum[i];
      if (s > s0 + 1e-6 && s < s1 - 1e-6) out.push(s);
    }
    return out;
  };
  return { len, at, between, closed };
}

// Feed along `path` from s0 to s1 at height zOf(s), stopping at every corner
// and at every distance in `stops`.
function feedAlong(moves, path, s0, s1, zOf, feed, stops = []) {
  const all = [...path.between(s0, s1), ...stops.filter(s => s > s0 + 1e-6 && s < s1 - 1e-6), s1].sort((a, b) => a - b);
  for (const s of all) moves.push({ type: 'feed', ...path.at(s), z: zOf(s), f: feed });
}

/**
 * Cut a path at depth z, entering from `from` (the height already cut to).
 * The tool must already be over at(start) at or above `from`.
 * ramp: slope in degrees, or 0 to go straight down.
 * keepAbove(s): lowest allowed height at s (holding tabs), with its stops.
 * Returns where on the path it ended.
 */
export function cutPath(moves, path, start, z, from, { ramp = 0, feed, plunge, keepAbove = null, stops = [] }) {
  const floor = s => (keepAbove ? Math.max(z, keepAbove(s)) : z);
  const drop = from - z;
  let s = start;
  if (ramp > 0 && drop > 1e-6 && path.len > 0.5) {
    const need = drop / Math.tan(ramp * Math.PI / 180);
    moves.push({ type: 'feed', ...path.at(s), z: Math.max(from, floor(s)), f: plunge });
    if (path.closed) {
      // Spiral down around the loop, then one full lap at depth from there.
      const slope = d => Math.max(floor(d), from - (d - start) * drop / need);
      feedAlong(moves, path, start, start + need, slope, plunge, stops);
      s = start + need;
    } else {
      // Zigzag down the open path, ending at its start.
      const legs = Math.max(2, 2 * Math.ceil(need / path.len / 2));
      for (let k = 0; k < legs; k++) {
        const z0 = from - drop * k / legs, z1 = from - drop * (k + 1) / legs;
        const pts = path.between(0, path.len);
        const seq = k % 2 === 0 ? [...pts, path.len] : [...pts.reverse(), 0];
        for (const d of seq) { const t = k % 2 === 0 ? d / path.len : 1 - d / path.len; moves.push({ type: 'feed', ...path.at(d), z: z0 + (z1 - z0) * t, f: plunge }); }
      }
      s = 0;
    }
  } else {
    moves.push({ type: 'feed', ...path.at(s), z: floor(s), f: plunge });
  }
  const end = path.closed ? s + path.len : path.len;
  feedAlong(moves, path, s, end, floor, feed, stops);
  return end;
}

// ── Clearing ─────────────────────────────────────────────────────────────────

/**
 * Which passes run alongside each other: near[i] = the others within `reach`.
 * paths: [{ pts, closed }].
 */
export function neighbours(paths, reach) {
  const near = paths.map(() => new Set()), grid = new Map(), pts = [];
  paths.forEach((p, id) => {
    const n = p.pts.length;
    for (let i = 0; i < (p.closed ? n : n - 1); i++) {
      const a = p.pts[i], b = p.pts[(i + 1) % n], k = Math.max(1, Math.ceil(hyp(b.x - a.x, b.y - a.y) / (reach / 2)));
      for (let j = 0; j < k; j++) pts.push({ x: a.x + (b.x - a.x) * j / k, y: a.y + (b.y - a.y) * j / k, id });
    }
    if (!p.closed && n) pts.push({ ...p.pts[n - 1], id });
  });
  const key = (x, y) => x * 73856093 + y * 19349663;
  for (const q of pts) { const k = key(Math.floor(q.x / reach), Math.floor(q.y / reach)); (grid.get(k) || grid.set(k, []).get(k)).push(q); }
  const r2 = (reach * 1.04) ** 2; // the points are up to half a reach apart along a path
  for (const q of pts) {
    const cx = Math.floor(q.x / reach), cy = Math.floor(q.y / reach);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of grid.get(key(cx + i, cy + j)) || []) {
      if (o.id > q.id && !near[q.id].has(o.id) && (o.x - q.x) ** 2 + (o.y - q.y) ** 2 <= r2) { near[q.id].add(o.id); near[o.id].add(q.id); }
    }
  }
  return near;
}

/**
 * Keeps track of which passes may be started after a lift. `near` as above; the
 * list is in cutting order. A pass is ready once no pass beside it that comes
 * earlier in the list is still waiting, so each pocket is cut in its own order
 * while the tool is free to do whichever pocket is closest.
 */
export function startable(near) {
  const waiting = near.map((set, i) => { let n = 0; for (const j of set) if (j < i) n++; return n; });
  return { ready: i => waiting[i] === 0, done: i => { for (const j of near[i]) if (j > i) waiting[j]--; } };
}

/**
 * Cuts every pass at every level.
 * open: where the tool can already move freely at full depth (cleared before by
 * another tool). It travels there without lifting, and comes down there instead
 * of working its way into solid wood.
 * centers: region the tool center must stay in (used to decide where it may
 * slide to the next pass without lifting).
 */
export function emitPasses(moves, passes, centers, { levels, topZ, safeZ, feed, plunge, toolR, entry = 'plunge', ramp = 3, helixR = 0, insideOut = false, alternate = false, open = [] }) {
  if (!passes.length) return;
  const inside = containsTest(insetRegion(centers, -0.01));
  const reach = toolR * 2 * 1.2;
  const canSlide = (a, b) => {
    const d = hyp(b.x - a.x, b.y - a.y);
    if (d > reach) return false;
    const n = Math.max(2, Math.ceil(d / (toolR * 0.2)));
    for (let i = 0; i <= n; i++) if (!inside(a.x + (b.x - a.x) * i / n, a.y + (b.y - a.y) * i / n)) return false;
    return true;
  };
  const free = open.length ? containsTest(open) : null;
  const allFree = (a, b) => {
    if (!free) return false;
    const n = Math.max(1, Math.ceil(hyp(b.x - a.x, b.y - a.y) / (toolR * 0.2)));
    for (let i = 0; i <= n; i++) if (!free(a.x + (b.x - a.x) * i / n, a.y + (b.y - a.y) * i / n)) return false;
    return true;
  };
  // A spot close to p where the tool can drop straight down, with a clear run to p.
  const dropIn = p => {
    if (!free) return null;
    if (free(p.x, p.y)) return p;
    for (let r = toolR * 0.25; r <= toolR * 4; r += toolR * 0.25) for (let k = 0; k < 24; k++) {
      const q = { x: p.x + r * Math.cos(k * Math.PI / 12), y: p.y + r * Math.sin(k * Math.PI / 12) };
      if (!free(q.x, q.y)) continue;
      const n = Math.ceil(r / (toolR * 0.2));
      let ok = true;
      for (let i = 0; i <= n && ok; i++) ok = inside(q.x + (p.x - q.x) * i / n, q.y + (p.y - q.y) * i / n);
      if (ok) return q;
    }
    return null;
  };
  const items = passes.map(p => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of p.pts) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    return { ...p, path: measured(p.pts, p.closed), x0, y0, x1, y1 };
  }).filter(p => p.path.len > 1e-3);
  // Quick test that saves measuring passes that are nowhere near.
  const boxDist = (it, q) => hyp(Math.max(it.x0 - q.x, 0, q.x - it.x1), Math.max(it.y0 - q.y, 0, q.y - it.y1));
  if (insideOut) items.reverse();
  items.forEach((it, i) => { it.id = i; });
  const near = neighbours(items, reach);
  // Nearest distance along a pass to a point; open passes may only be entered at an end.
  const nearest = (it, q) => {
    if (!it.closed) {
      const a = it.pts[0], b = it.pts[it.pts.length - 1];
      const da = hyp(a.x - q.x, a.y - q.y), db = hyp(b.x - q.x, b.y - q.y);
      return da <= db ? { d: da, s: 0, flip: false } : { d: db, s: 0, flip: true };
    }
    let best = { d: Infinity, s: 0 }, run = 0;
    const n = it.pts.length;
    for (let i = 0; i < n; i++) {
      const a = it.pts[i], b = it.pts[(i + 1) % n], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2)) : 0;
      const d = hyp(a.x + t * dx - q.x, a.y + t * dy - q.y), l = Math.sqrt(l2);
      if (d < best.d) best = { d, s: run + t * l };
      run += l;
    }
    return best;
  };

  let prev = topZ;
  for (const z of levels) {
    const left = [...items], order = startable(near);
    let at = null, count = 0;
    while (left.length) {
      let pick = 0, hit = { s: 0, flip: false }, slide = false;
      if (at) {
        let bd = Infinity;
        for (let i = 0; i < left.length; i++) {
          if (boxDist(left[i], at) >= Math.min(bd, reach + 1e-9)) continue;
          const h = nearest(left[i], at);
          if (h.d < bd && h.d <= reach) {
            const p = left[i].closed ? left[i].path.at(h.s) : (h.flip ? left[i].pts[left[i].pts.length - 1] : left[i].pts[0]);
            if (canSlide(at, p)) { bd = h.d; pick = i; hit = h; slide = true; }
          }
        }
        if (!slide) {
          // Lifting (or crossing cleared ground): on to the closest pocket that is ready.
          bd = Infinity;
          for (let i = 0; i < left.length; i++) {
            if (!order.ready(left[i].id) || boxDist(left[i], at) >= bd) continue;
            const h = nearest(left[i], at);
            if (h.d < bd) { bd = h.d; pick = i; hit = h; }
          }
          const it = left[pick], p = it.closed ? it.path.at(hit.s) : (hit.flip ? it.pts[it.pts.length - 1] : it.pts[0]);
          if (allFree(at, p)) slide = true;
        }
      }
      const [it] = left.splice(pick, 1);
      order.done(it.id);
      let path = it.path, s0 = hit.s;
      if (hit.flip) path = measured([...it.pts].reverse(), false);
      if (alternate && count % 2 === 1 && it.closed) { path = measured([...it.pts].reverse(), true); s0 = path.len - s0; }
      count++;
      const p = path.at(s0);
      if (slide) {
        moves.push({ type: 'feed', x: p.x, y: p.y, z, f: feed });
        feedAlong(moves, path, s0, path.closed ? s0 + path.len : path.len, () => z, feed);
        at = path.at(path.closed ? s0 : path.len);
        continue;
      }
      if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
      let end;
      const down = prev > z ? dropIn(p) : null;
      if (down) {
        moves.push({ type: 'rapid', x: down.x, y: down.y, z: safeZ });
        moves.push({ type: 'feed', x: down.x, y: down.y, z, f: plunge });
        if (down !== p) moves.push({ type: 'feed', x: p.x, y: p.y, z, f: feed });
        end = cutPath(moves, path, path.closed ? s0 : 0, z, z, { feed, plunge });
        at = path.at(end);
        continue;
      }
      if (entry === 'helical' && helixR > 0) {
        const r = Math.min(helixR, toolR * 0.9);
        // The helix is cut around the start point, if it fits.
        const fits = [0, 1, 2, 3, 4, 5, 6, 7].every(k => inside(p.x + r * Math.cos(k * Math.PI / 4), p.y + r * Math.sin(k * Math.PI / 4)));
        if (fits) {
          moves.push({ type: 'rapid', x: p.x + r, y: p.y, z: safeZ });
          moves.push({ type: 'feed', x: p.x + r, y: p.y, z: prev, f: plunge });
          const turns = Math.max(1, Math.ceil((prev - z) / Math.max(0.3, toolR * 0.5))), n = turns * 24;
          for (let i = 1; i <= n; i++) moves.push({ type: 'feed', x: p.x + r * Math.cos(i * Math.PI / 12), y: p.y + r * Math.sin(i * Math.PI / 12), z: prev - (prev - z) * i / n, f: plunge });
          end = cutPath(moves, path, s0, z, z, { feed, plunge });
          at = path.at(end);
          continue;
        }
      }
      moves.push({ type: 'rapid', x: p.x, y: p.y, z: safeZ });
      end = cutPath(moves, path, path.closed ? s0 : 0, z, prev, { ramp: entry === 'plunge' ? 0 : ramp, feed, plunge });
      at = path.at(end);
    }
    if (at) moves.push({ type: 'rapid', x: at.x, y: at.y, z: safeZ });
    prev = z;
  }
}

// ── Rapids ───────────────────────────────────────────────────────────────────

// Makes every rapid square: up first and then across, or across and then down.
// A diagonal G0 out of a pocket would run through its wall.
export function squareRapids(moves) {
  const out = [];
  let x = null, y = null, z = null;
  for (const m of moves) {
    const nx = m.x ?? x, ny = m.y ?? y, nz = m.z ?? z;
    if (m.type === 'rapid' && nz != null) {
      const sideways = nx !== x || ny !== y;
      if (sideways && nx != null) {
        if (z == null || nz > z) out.push({ type: 'rapid', z: nz }, { type: 'rapid', x: nx, y: ny, z: nz });
        else if (nz < z) out.push({ type: 'rapid', x: nx, y: ny, z }, { type: 'rapid', x: nx, y: ny, z: nz });
        else out.push(m);
      } else out.push(m);
    } else out.push(m);
    x = nx; y = ny; z = nz;
  }
  return out;
}

// A slow plunge from safe height spends most of its time in air. Come down fast to
// `near`, just above the wood, and only plunge from there.
export function quickDown(moves, near) {
  const out = [];
  let x = null, y = null, z = null;
  for (const m of moves) {
    const nx = m.x ?? x, ny = m.y ?? y, nz = m.z ?? z;
    if (m.type === 'feed' && nx === x && ny === y && z > near + 0.01 && nz < near - 0.01) out.push({ type: 'rapid', x, y, z: near });
    out.push(m);
    x = nx; y = ny; z = nz;
  }
  return out;
}

// 3D carving from an STL model.
//
// The model is turned into a grid of surface heights (straight down view), and
// the bit is lowered onto it at every point it visits, so it can't cut into the
// model whatever its shape. Roughing works down in steps; the finish follows.
//
// Heights: 0 = the top of the model. It sits `drop` below the top of the board.

import { createSim, makeCutter } from './cutSim';
import { blur, edgeLoops } from './traceEngine';

const EMPTY = -1e9;
const TOL = 0.01; // mm

/** Loose triangles (9 numbers each) → model centred on X0 Y0 with its top at Z0. */
export function makeModel(positions, name = 'model') {
  const pos = Float32Array.from(positions);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) { const a = i % 3; if (pos[i] < lo[a]) lo[a] = pos[i]; if (pos[i] > hi[a]) hi[a] = pos[i]; }
  if (!pos.length || !lo.every(isFinite) || !hi.every(isFinite)) return null;
  const off = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]];
  for (let i = 0; i < pos.length; i++) pos[i] -= off[i % 3];
  return { name, pos, w: hi[0] - lo[0], l: hi[1] - lo[1], h: hi[2] - lo[2], scale: 1, zScale: 1, drop: 0 };
}

/** Quarter turn. 'z' spins it flat on the board, 'x' tips it up. */
export function turnModel(m, axis) {
  const p = new Float32Array(m.pos.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = m.pos[i], y = m.pos[i + 1], z = m.pos[i + 2];
    if (axis === 'z') { p[i] = -y; p[i + 1] = x; p[i + 2] = z; }
    else { p[i] = x; p[i + 1] = -z; p[i + 2] = y; }
  }
  return { ...makeModel(p, m.name), scale: m.scale, zScale: m.zScale, drop: m.drop };
}

/** Size on the board, in mm. */
export const modelSize = m => ({ w: m.w * m.scale, l: m.l * m.scale, h: m.h * m.scale * m.zScale });

/** The bit of a pass. shape is for bits typed in by hand: 'ball' | 'flat' | 'taper'. */
export function reliefCutter({ tool, diameter, shape = 'ball', tipDia = 1, taper = 5 }) {
  const R = (tool?.diameter || diameter || 6.35) / 2, tan = d => Math.tan(d * Math.PI / 180);
  if (tool) {
    if (tool.type === 'ball') return makeCutter({ R, ball: true });
    if (tool.type === 'tapered' && tool.taperAngle > 0) return makeCutter({ R, tan: tan(tool.taperAngle), tipR: (tool.tipDiameter || 0) / 2, ball: tool.taperAngle < 10 && tool.tipDiameter > 0 });
    return makeCutter({ R });
  }
  if (shape === 'flat') return makeCutter({ R });
  if (shape === 'taper') return makeCutter({ R, tan: tan(Math.max(0.5, taper)), tipR: Math.min(R, tipDia / 2), ball: tipDia > 0 });
  return makeCutter({ R, ball: true });
}

/** The two bits an operation uses. No finish bit picked = the roughing bit again. */
export function reliefBits(op, tools = []) {
  const p = op.params || {}, find = id => (id ? tools.find(t => String(t.id) === String(id)) || null : null);
  const tool = find(op.toolId), fTool = find(p.finishToolId);
  const rough = { tool, key: op.toolId || 'relief-rough', cutter: reliefCutter({ tool, diameter: p.toolDiameter, shape: p.toolShape, tipDia: p.toolTipDia, taper: p.toolTaper }) };
  const own = fTool || (!p.finishToolId && p.finishToolDiameter > 0);
  const finish = own
    ? { tool: fTool, key: p.finishToolId || 'relief-finish', cutter: reliefCutter({ tool: fTool, diameter: p.finishToolDiameter, shape: p.finishShape, tipDia: p.finishTipDia, taper: p.finishTaper }) }
    : rough;
  // Cutting the finished piece out: the roughing bit unless another is picked.
  const cTool = p.cutToolId === 'typed' ? null : find(p.cutToolId);
  const cut = cTool || p.cutToolId === 'typed'
    ? { tool: cTool, key: cTool ? p.cutToolId : 'relief-cut', cutter: reliefCutter({ tool: cTool, diameter: p.cutToolDiameter, shape: 'flat' }) }
    : rough;
  return { rough, finish, cut };
}

export const bitWords = c => {
  const d = +(c.R * 2).toFixed(3);
  if (c.tan > 0) return `${c.ball ? 'Tapered ball' : 'Tapered bit'} ${+(c.tipR * 2).toFixed(3)}mm tip, ${+(Math.atan(c.tan) * 180 / Math.PI).toFixed(2)} deg per side`;
  return `${c.ball ? 'Ball nose' : 'Endmill'} dia ${d}mm`;
};

/** How high the ridges between passes stand on level ground. */
export function ridgeHeight(cutter, step) {
  const e = Math.min(step / 2, cutter.R);
  return Math.max(0, cutter.height(e));
}

/**
 * Heights of the model over `box`, seen from above. Cells with no model: EMPTY.
 * pad = extra empty cells all round, so a bit near the edge stays on the grid.
 */
export function heightGrid(model, cx, cy, box, res, pad) {
  const nx = Math.max(1, Math.round((box.x1 - box.x0) / res)), ny = Math.max(1, Math.round((box.y1 - box.y0) / res));
  const W = nx + 2 * pad, H = ny + 2 * pad, x0 = box.x0 + res / 2 - pad * res, y0 = box.y0 + res / 2 - pad * res; // cell centres
  const z = new Float32Array(W * H).fill(EMPTY);
  const { pos, scale: s } = model, sz = s * model.zScale;
  for (let t = 0; t + 8 < pos.length; t += 9) {
    const ax = (pos[t] * s + cx - x0) / res, ay = (pos[t + 1] * s + cy - y0) / res, az = pos[t + 2] * sz;
    const bx = (pos[t + 3] * s + cx - x0) / res, by = (pos[t + 4] * s + cy - y0) / res, bz = pos[t + 5] * sz;
    const dx = (pos[t + 6] * s + cx - x0) / res, dy = (pos[t + 7] * s + cy - y0) / res, dz = pos[t + 8] * sz;
    const area = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    if (Math.abs(area) < 1e-12) continue;
    const j0 = Math.max(pad, Math.ceil(Math.min(ay, by, dy) - 1e-6)), j1 = Math.min(pad + ny - 1, Math.floor(Math.max(ay, by, dy) + 1e-6));
    const i0 = Math.max(pad, Math.ceil(Math.min(ax, bx, dx) - 1e-6)), i1 = Math.min(pad + nx - 1, Math.floor(Math.max(ax, bx, dx) + 1e-6));
    const top = Math.max(az, bz, dz), low = Math.min(az, bz, dz);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const v = ((i - ax) * (dy - ay) - (j - ay) * (dx - ax)) / area, w = ((bx - ax) * (j - ay) - (by - ay) * (i - ax)) / area;
      if (v < -1e-6 || w < -1e-6 || v + w > 1 + 1e-6) continue;
      const h = Math.min(top, Math.max(low, az + v * (bz - az) + w * (dz - az))), q = j * W + i;
      if (h > z[q]) z[q] = h;
    }
  }
  return { z, W, H, x0, y0, res, pad, nx, ny };
}

/**
 * The model's outside edge seen from above, as closed loops of points in mm.
 * Holes through it are left out: this is for cutting the whole piece free.
 */
export function modelOutline(model, cx, cy) {
  const { w, l } = modelSize(model), res = Math.max(0.12, Math.sqrt(w * l / 3e6));
  const g = heightGrid(model, cx, cy, { x0: cx - w / 2, x1: cx + w / 2, y0: cy - l / 2, y1: cy + l / 2 }, res, 5);
  const gray = Float32Array.from(g.z, v => (v === EMPTY ? 1 : 0));
  const area = p => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j].x * p[i].y - p[i].x * p[j].y; return Math.abs(s / 2); };
  const within = (q, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i].y > q.y) !== (p[j].y > q.y) && q.x < (p[j].x - p[i].x) * (q.y - p[i].y) / (p[j].y - p[i].y) + p[i].x) c = !c; return c; };
  const loops = edgeLoops(blur(gray, g.W, g.H, 0.8), g.W, g.H, 0.5)
    .map(p => p.map(q => ({ x: g.x0 + q.x * res, y: g.y0 + q.y * res })))
    .map(p => ({ p, a: area(p) })).filter(o => o.a > 10).sort((a, b) => b.a - a.a);
  const out = [];
  for (const { p } of loops) if (!out.some(big => within(p[0], big))) out.push(simplify(p, 0.04));
  return out;
}

// Closed loop with fewer points, none further than tol from the original.
function simplify(p, tol) {
  const n = p.length, keep = new Uint8Array(n);
  let far = 0;
  for (let i = 1; i < n; i++) if (Math.hypot(p[i].x - p[0].x, p[i].y - p[0].y) > Math.hypot(p[far].x - p[0].x, p[far].y - p[0].y)) far = i;
  keep[0] = keep[far] = 1;
  const todo = [[0, far], [far, n]];
  while (todo.length) {
    const [i, j] = todo.pop(), a = p[i], b = p[j % n], ex = b.x - a.x, ey = b.y - a.y, L2 = ex * ex + ey * ey || 1e-12;
    let worst = tol, at = -1;
    for (let k = i + 1; k < j; k++) { const t = Math.max(0, Math.min(1, ((p[k].x - a.x) * ex + (p[k].y - a.y) * ey) / L2)), d = Math.hypot(p[k].x - a.x - t * ex, p[k].y - a.y - t * ey); if (d > worst) { worst = d; at = k; } }
    if (at > 0) { keep[at] = 1; todo.push([i, at], [at, j]); }
  }
  return p.filter((_, i) => keep[i]);
}

/**
 * The lowest spot carved. Models have stray pinholes and slivers no bit gets
 * into, so the lowest 1 in 5000 of it doesn't count.
 */
function lowest(z) {
  const BINS = 4000, count = new Uint32Array(BINS + 1);
  let low = 0, n = 0;
  for (const v of z) if (v !== EMPTY) { n++; if (v < low) low = v; }
  if (!(low < 0)) return 0;
  for (const v of z) if (v !== EMPTY) count[Math.min(BINS, Math.max(0, Math.floor(v / low * BINS)))]++;
  let b = BINS, below = 0;
  while (b > 0 && (below += count[b]) <= n / 5000) b--;
  return low * Math.min(1, (b + 1) / BINS);
}

/** How far down the carving goes, top to lowest spot seen from above, as a share of the model's height. */
export function carvedShare(model) {
  const m = { ...model, scale: 1, zScale: 1 }, res = Math.max(m.w, m.l) / 400;
  const g = heightGrid(m, 0, 0, { x0: -m.w / 2, x1: m.w / 2, y0: -m.l / 2, y1: m.l / 2 }, res, 0);
  return m.h > 0 ? -lowest(g.z) / m.h : 0;
}

// Points closer than tol to a straight line go. pts: { s, z }.
function thin(pts, tol) {
  const n = pts.length;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const todo = [[0, n - 1]];
  while (todo.length) {
    const [a, b] = todo.pop(), A = pts[a], B = pts[b], m = (B.z - A.z) / ((B.s - A.s) || 1e-9);
    let worst = tol, at = -1;
    for (let k = a + 1; k < b; k++) { const d = Math.abs(pts[k].z - A.z - m * (pts[k].s - A.s)); if (d > worst) { worst = d; at = k; } }
    if (at > 0) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Parallel lines over the grid, and how low the bit's tip can go at each point.
// The bit is stopped by the model grown by `allow` on every side.
let watcher = null, stage = [0, 1];
/** fn(percent) while a model is worked out; null to stop. */
export function watchRelief(fn) { watcher = fn; }
export const tell = part => watcher?.(Math.min(99, Math.floor(100 * (stage[0] + (stage[1] - stage[0]) * part))));
/** The next part of the work is this much of the whole. */
export const reliefStage = (from, to) => { stage = [from, to]; tell(0); };

function makeLines(grid, cutter, allow, step, axis, wall, base) {
  const { z, W, res, pad, nx, ny } = grid;
  const along = axis === 'x' ? nx : ny, across = axis === 'x' ? ny : nx;
  const dA = axis === 'x' ? 1 : W, dC = axis === 'x' ? W : 1;           // index step along / across
  const a0 = axis === 'x' ? grid.x0 : grid.y0, c0 = axis === 'x' ? grid.y0 : grid.x0;
  const first = c0 + pad * res, last = c0 + (pad + across - 1) * res;
  const n = Math.max(1, Math.ceil((last - first) / step - 1e-6));
  // A square-cornered bit stands half a cell off, so grid rounding can't put its corner in a wall.
  const reach = cutter.R + allow + (cutter.flatR > 0 && cutter.tan === 0 ? res / 2 : 0), cells = Math.ceil(reach / res);
  const kernels = new Map();
  const kernel = f0 => { // f0: how far past row 0 the line sits, in cells (to the nearest 1/16)
    const frac = Math.round(f0 * 16) / 16;
    if (kernels.has(frac)) return kernels.get(frac);
    const list = [];
    for (let c = -cells; c <= cells + 1; c++) for (let a = -cells; a <= cells; a++) {
      const e = Math.hypot(a, c - frac) * res;
      if (e < reach) list.push([a * dA + c * dC, cutter.height(Math.min(cutter.R, Math.max(0, e - allow)))]);
    }
    list.sort((p, q) => p[1] - q[1]);
    const made = { off: Int32Array.from(list, k => k[0]), h: Float32Array.from(list, k => k[1]) };
    kernels.set(frac, made);
    return made;
  };
  const outside = wall ? 0 - base : EMPTY; // uncut board beside the model, when the bit has to stay inside it
  // Highest wood within reach of each point of a row: nothing further out than
  // that can stop the bit, which is what keeps this quick.
  const peaks = row => {
    const col = new Float32Array(along + 2 * cells).fill(EMPTY), out = new Float32Array(along);
    for (let c = Math.max(0, row - cells); c <= Math.min(across + 2 * pad - 1, row + cells + 1); c++)
      for (let a = 0; a < col.length; a++) { const q = (pad - cells + a) * dA + c * dC; let v = z[q]; if (v === EMPTY && wall) v = outside; if (v > col[a]) col[a] = v; }
    const win = []; // sliding maximum
    let head = 0;
    for (let a = 0; a < col.length; a++) {
      while (win.length > head && col[win[win.length - 1]] <= col[a]) win.pop();
      win.push(a);
      if (win[head] < a - 2 * cells) head++;
      if (a >= 2 * cells) out[a - 2 * cells] = col[win[head]];
    }
    return out;
  };
  const drop = (q, k, peak) => {
    let m = EMPTY;
    const { off, h } = k;
    for (let i = 0; i < off.length; i++) {
      if (peak - h[i] <= m) break;
      let v = z[q + off[i]];
      if (v === EMPTY) { if (!wall) continue; v = outside; }
      if (v - h[i] > m) m = v - h[i];
    }
    return m === EMPTY ? EMPTY : m + allow + base;
  };
  const at = c => { const f = (c - c0) / res, row = Math.min(pad + across - 1, Math.floor(f + 1e-6)); return { row, k: kernel(Math.max(0, f - row)) }; };
  // Lowest tip height at points i0..i1 of a line at c (used for stepping over).
  const over = (c, i0, i1) => {
    const { row, k } = at(c);
    let m = EMPTY;
    for (let i = i0; i <= i1; i++) { const t = drop((pad + i) * dA + row * dC, k, Infinity); if (t > m) m = t; }
    return m;
  };
  const lines = [];
  for (let l = 0; l <= n; l++) {
    const c = n ? first + (last - first) * l / n : first, { row, k } = at(c), top = peaks(row);
    const t = new Float32Array(along);
    for (let i = 0; i < along; i++) {
      const q = (pad + i) * dA + row * dC;
      t[i] = z[q] === EMPTY && z[q + dC] === EMPTY ? NaN : drop(q, k, top[i]); // the bit's centre stays over the model
      if (t[i] === EMPTY) t[i] = NaN;
    }
    lines.push({ c, t });
    if ((l & 15) === 0) tell(l / Math.max(1, n));
  }
  return { lines, along, a0: a0 + pad * res, res, axis, step: n ? (last - first) / n : step, over };
}

const point = (L, c, i, z) => { const s = L.a0 + i * L.res; return L.axis === 'x' ? { x: s, y: c, z } : { x: c, y: s, z }; };

/**
 * One sweep over the lines. zAt(line, i) = tip height; wants(line, i) = is there
 * anything to cut; free(line, i) = height the bit can drop to quickly.
 */
function sweep(moves, L, { zAt, wants, free, floor }, { safeZ, feed, plunge, tol, slowDown }) {
  const join = Math.ceil(4 / L.res); // shorter gaps are fed across, not lifted over
  const runs = [];
  L.lines.forEach((ln, k) => {
    let a = -1, last = -1;
    const end = () => { if (a >= 0) runs.push({ k, a, b: last, done: false }); a = -1; };
    for (let i = 0; i < L.along; i++) {
      if (Number.isNaN(ln.t[i])) { end(); continue; }
      if (!wants(k, i)) { if (a >= 0 && i - last > join) end(); continue; }
      if (a < 0) a = i;
      last = i;
    }
    end();
  });
  if (!runs.length) return 0;
  const byLine = L.lines.map(() => []);
  for (const r of runs) byLine[r.k].push(r);
  const push = (p, f) => moves.push({ type: 'feed', ...p, f });
  let left = runs.length, here = null; // { k, i, z }
  while (left) {
    if (watcher && (left & 63) === 0) tell(1 - left / runs.length);
    let next = null, fromB = false, link = null;
    if (here) {
      // Step over to the next line while staying in the cut.
      for (const dk of [1, -1]) {
        const k = here.k + dk;
        for (const r of byLine[k] || []) {
          if (r.done) continue;
          for (const b of [false, true]) {
            const i = b ? r.b : r.a, gap = Math.abs(i - here.i) * L.res;
            if (gap > Math.max(3 * L.step, 3) || (link && gap >= link.gap)) continue;
            const lo = Math.min(i, here.i), hi = Math.max(i, here.i);
            let z = Math.max(here.z, zAt(k, i), L.over((L.lines[here.k].c + L.lines[k].c) / 2, lo, hi), floor);
            for (let j = lo; j <= hi; j++) for (const m of [here.k, k]) if (!Number.isNaN(L.lines[m].t[j])) z = Math.max(z, zAt(m, j));
            if (hi > lo && [...Array(hi - lo + 1)].some((_, j) => Number.isNaN(L.lines[here.k].t[lo + j]) && Number.isNaN(L.lines[k].t[lo + j]))) continue;
            link = { gap, z }; next = r; fromB = b;
          }
        }
        if (next) break;
      }
    }
    if (!next) {
      link = null;
      let best = Infinity;
      for (const r of runs) {
        if (r.done) continue;
        if (!here) { next = r; fromB = false; break; }
        const dc = Math.abs(L.lines[r.k].c - L.lines[here.k].c);
        if (dc >= best) { if (r.k > here.k) break; continue; }
        for (const b of [false, true]) { const d = Math.hypot(dc, ((b ? r.b : r.a) - here.i) * L.res); if (d < best) { best = d; next = r; fromB = b; } }
      }
    }
    next.done = true; left--;
    const c = L.lines[next.k].c, dir = fromB ? -1 : 1, i0 = fromB ? next.b : next.a, i1 = fromB ? next.a : next.b;
    const pts = [];
    for (let i = i0; ; i += dir) { pts.push({ s: i, z: zAt(next.k, i) }); if (i === i1) break; }
    for (const p of pts) p.s *= L.res; // same units both ways
    const path = thin(pts, tol).map(p => ({ i: Math.round(p.s / L.res), z: p.z }));
    if (link) {
      if (link.z > here.z + TOL) push(point(L, L.lines[here.k].c, here.i, link.z), feed);
      push(point(L, c, i0, link.z), feed);
      if (path[0].z < link.z - TOL) push(point(L, c, i0, path[0].z), plunge);
    } else {
      if (here) moves.push({ type: 'rapid', ...point(L, L.lines[here.k].c, here.i, safeZ) });
      moves.push({ type: 'rapid', ...point(L, c, i0, safeZ) });
      const f = Math.min(safeZ, Math.max(free(next.k, i0), path[0].z) + 0.5);
      moves.push({ type: 'rapid', ...point(L, c, i0, f) });
      push(point(L, c, i0, path[0].z), plunge);
    }
    for (let j = 1; j < path.length; j++) {
      const down = path[j - 1].z - path[j].z, len = Math.hypot(down, (path[j].i - path[j - 1].i) * L.res);
      // Going downhill into solid wood, the end of the bit does the cutting.
      push(point(L, c, path[j].i, path[j].z), slowDown && down > 0 ? Math.max(plunge, Math.min(feed, Math.round(plunge * len / down / 10) * 10)) : feed);
    }
    here = { k: next.k, i: i1, z: path[path.length - 1].z };
  }
  moves.push({ type: 'rapid', ...point(L, L.lines[here.k].c, here.i, safeZ) });
  return runs.length;
}

// The wood still standing, on a coarser grid: where the finish bit has to take
// it in steps, and how low it can drop quickly.
function woodLeft(box, top, reach) {
  const w = box.x1 - box.x0 + 2 * reach, l = box.y1 - box.y0 + 2 * reach, res = Math.max(0.3, Math.sqrt(w * l / 1.5e6));
  const x0 = box.x0 - reach, y0 = box.y0 - reach, W = Math.ceil(w / res) + 1, H = Math.ceil(l / res) + 1;
  const sim = createSim({ x0, y0, res, W, H }, top, null);
  const cell = (L, k, i) => { const p = point(L, L.lines[k].c, i, 0); return [Math.round((p.x - x0) / res), Math.round((p.y - y0) / res)]; };
  return {
    cut(moves, from, cutter) {
      for (let i = Math.max(1, from); i < moves.length; i++) {
        if (moves[i].type !== 'rapid') sim.carve(moves[i - 1], moves[i], cutter, false);
        if ((i & 1023) === 0) tell(i / moves.length);
      }
    },
    at(L, k, i) { const [a, b] = cell(L, k, i); return top - sim.depth[b * W + a]; },
    clear(L, k, i, cutter) {
      const [a, b] = cell(L, k, i), n = Math.ceil(cutter.R / res) + 1;
      let z = -Infinity;
      for (let j = Math.max(0, b - n); j <= Math.min(H - 1, b + n); j++) for (let q = Math.max(0, a - n); q <= Math.min(W - 1, a + n); q++) {
        const e = Math.max(0, Math.hypot(q - a, j - b) - 1) * res;
        if (e <= cutter.R) z = Math.max(z, top - sim.depth[j * W + q] - cutter.height(e));
      }
      // Steep-sided bits touch much higher up for a hair of sideways error.
      return Math.min(top, z + (cutter.tan > 0 ? Math.min(6, res / cutter.tan) : 0.5));
    },
  };
}

/** The part of the board the rough pass covers when it clears around the model. */
function clearedBox(p, stock, box, cutter) {
  const keep = Math.max(0, p.clearKeep ?? 0), inset = keep > 0 ? keep + cutter.R : 0; // the bit's side stops at the wood that stays
  return { x0: Math.min(box.x0, stock.x0 + inset), x1: Math.max(box.x1, stock.x1 - inset), y0: Math.min(box.y0, stock.y0 + inset), y1: Math.max(box.y1, stock.y1 - inset) };
}

/** op with resolved params, stock = that board, model from makeModel(). */
export function generateRelief(op, { model, stock, tools = [] }) {
  const p = op.params || {}, warnings = [];
  const fail = w => ({ moves: [], subToolpaths: [], warnings: [w] });
  if (!model) return fail('No 3D model loaded. Click Load STL.');
  if (!stock) return fail('Set the board size on the Stock tab first.');
  const len = v => `${(v / 25.4).toFixed(3)}" (${v.toFixed(1)} mm)`;
  const top = p.topZ ?? 0, safeZ = p.safeZ ?? top + 5, base = top - (model.drop || 0);
  const { w, l, h } = modelSize(model);
  const cx = (stock.x0 + stock.x1) / 2, cy = (stock.y0 + stock.y1) / 2;
  const box = { x0: Math.max(stock.x0, cx - w / 2), x1: Math.min(stock.x1, cx + w / 2), y0: Math.max(stock.y0, cy - l / 2), y1: Math.min(stock.y1, cy + l / 2) };
  if (!(box.x1 - box.x0 > 0.5 && box.y1 - box.y0 > 0.5) || !(h > 0)) return fail('The model has no size to carve. Check its size and units.');
  if (w > stock.x1 - stock.x0 + 0.05 || l > stock.y1 - stock.y0 + 0.05) warnings.push(`The model is bigger than the board (${(w / 25.4).toFixed(2)}" × ${(l / 25.4).toFixed(2)}"). What hangs over is not cut.`);

  const { rough, finish } = reliefBits(op, tools);
  const roughOn = !!p.roughEnabled, finishOn = p.finishEnabled !== false;
  const used = [roughOn && rough.cutter, finishOn && finish.cutter].filter(Boolean);
  if (!used.length) return fail('Turn on the rough pass, the finish pass, or both.');
  const area = (box.x1 - box.x0) * (box.y1 - box.y0), fine = Math.min(...used.map(c => (c.tan > 0 ? c.tipR || 0.5 : c.R)));
  const res = Math.max(Math.sqrt(area / 6e6), Math.min(0.15, Math.max(0.08, fine / 6)));
  const allow = Math.max(0, p.roughAllowance ?? 0.5), maxR = Math.max(...used.map(c => c.R)) + allow;
  const grid = heightGrid(model, cx, cy, box, res, Math.ceil(maxR / res) + 3);

  // Clearing around the model: the wood beside it comes down to the lowest spot
  // carved, so a bit working at the edge doesn't have a tall wall next to it.
  const clearing = roughOn && !!p.clearAround, ring = clearing ? clearedBox(p, stock, box, rough.cutter) : null;
  const wall = p.edges === 'inside' && !clearing, axes = p.direction === 'both' ? ['x', 'y'] : [p.direction === 'y' ? 'y' : 'x'];
  const roughStep = Math.max(0.1, p.roughStepover ?? rough.cutter.R * 0.8);
  let deepest = 0;
  const lift = p.zOffset ?? 0;
  const subs = [];

  if (roughOn) {
    const moves = [], c = rough.cutter;
    const step = roughStep, dpp = p.roughDepthPerPass > 0 ? p.roughDepthPerPass : Infinity;
    reliefStage(0.02, 0.08);
    let ground = grid;
    if (clearing) {
      const r2 = Math.max(res, Math.sqrt((ring.x1 - ring.x0) * (ring.y1 - ring.y0) / 6e6));
      ground = heightGrid(model, cx, cy, ring, r2, Math.ceil(maxR / r2) + 3);
      const { z, W, H, pad } = ground, floor = lowest(grid.z) - allow; // roughing stands `allow` off, so it ends right on the lowest spot
      for (let j = pad; j < H - pad; j++) for (let i = pad; i < W - pad; i++) if (z[j * W + i] === EMPTY) z[j * W + i] = floor;
    }
    const L = makeLines(ground, c, allow, step, axes[0], wall, base);
    reliefStage(0.08, 0.1);
    let bottom = top;
    for (const ln of L.lines) for (const t of ln.t) if (t < bottom) bottom = t;
    // Even steps, none deeper than asked.
    const steps = Math.max(1, Math.ceil((top - bottom) / dpp - 1e-3));
    for (let n = 1, above = top; n <= steps && bottom < top - TOL; n++) {
      const level = n === steps ? bottom : top - (top - bottom) * n / steps;
      const prev = above, lv = level;
      sweep(moves, L, {
        zAt: (k, i) => Math.max(lv, L.lines[k].t[i]), floor: lv,
        wants: (k, i) => Math.max(lv, L.lines[k].t[i]) < prev - TOL && L.lines[k].t[i] < prev - TOL,
        free: () => prev,
      }, { safeZ, feed: p.roughFeedRate ?? p.feedRate ?? 1500, plunge: p.plungeRate ?? 500, tol: 0.03, slowDown: true });
      above = lv;
    }
    deepest = Math.max(deepest, top - bottom);
    if (moves.length) subs.push({ name: 'Rough', color: '#ff8844', toolKey: rough.key, toolDesc: bitWords(c), rpm: p.spindleRpm || 18000, moves });
  }

  if (finishOn) {
    const moves = [], c = finish.cutter;
    const step = Math.max(0.05, p.stepover ?? 0.5), dpp = p.finishDepthPerPass > 0 ? p.finishDepthPerPass : Infinity;
    const how = { safeZ, feed: p.feedRate ?? 1500, plunge: (finish === rough ? p.plungeRate : p.finishPlungeRate ?? p.plungeRate) ?? 500, tol: TOL };
    reliefStage(0.1, 0.2);
    const left = woodLeft(box, top, maxR);
    for (const s of subs) left.cut(s.moves, 0, rough.cutter);
    let bite = 0;
    for (const axis of axes) {
      const from = axis === axes[0] ? 0.2 : 0.48, to = axes.length > 1 && axis === axes[0] ? 0.48 : 0.75;
      reliefStage(from, from + (to - from) * 0.7);
      const L = makeLines(grid, c, 0, step, axis, wall, base), T = (k, i) => L.lines[k].t[i] + lift;
      let bottom = top;
      for (const ln of L.lines) for (const t of ln.t) if (t + lift < bottom) bottom = t + lift;
      deepest = Math.max(deepest, top - bottom);
      if (axis === axes[0]) {
        // Take deep leftovers down in steps before the finish goes over everything.
        for (let above = top; above - dpp > bottom + TOL; above -= dpp) {
          const lv = above - dpp, start = moves.length;
          sweep(moves, L, {
            zAt: (k, i) => Math.max(lv, T(k, i)), floor: lv,
            wants: (k, i) => { const t = T(k, i), s0 = left.at(L, k, i); return t < lv - TOL && s0 > lv + 0.2 && s0 - t > dpp * 1.05; },
            free: (k, i) => left.clear(L, k, i, c),
          }, { ...how, tol: 0.03, slowDown: true });
          left.cut(moves, start, c);
        }
        for (let k = 0; k < L.lines.length; k++) for (let i = 0; i < L.along; i += 3) { const b = left.at(L, k, i) - T(k, i); if (b > bite) bite = b; }
      }
      reliefStage(from + (to - from) * 0.7, to);
      sweep(moves, L, {
        zAt: T, floor: -Infinity,
        wants: (k, i) => T(k, i) < top - TOL,
        free: (k, i) => left.clear(L, k, i, c),
      }, how);
    }
    if (dpp === Infinity && bite > Math.max(3, c.R * 2)) warnings.push(`The finish bit takes up to ${len(bite)} in one pass. Turn on the rough pass or set a Depth per Pass.`);
    if (moves.length) subs.push({ name: 'Finish', color: '#44ddaa', toolKey: finish.key, toolDesc: bitWords(c), rpm: (finish === rough ? p.spindleRpm : p.finishRpm ?? p.spindleRpm) || 18000, moves });
  }

  if (!subs.length) return { moves: [], subToolpaths: [], warnings: [...warnings, 'Nothing to cut: the model does not go below the top of the board.'] };
  const thick = stock.thickness;
  if (thick > 0 && deepest > thick + 0.05) warnings.push(`This cuts ${len(deepest)} deep and the board is ${len(thick)} thick, so it goes into the table.`);
  // With the wood around it cleared, cutting it out can start from down there.
  const cleared = clearing && subs[0]?.name === 'Rough' ? { z: base + lowest(grid.z), room: (p.clearKeep ?? 0) > 0 ? Math.min(box.x0 - ring.x0, ring.x1 - box.x1, box.y0 - ring.y0, ring.y1 - box.y1) + rough.cutter.R : Infinity } : null;
  return { moves: subs.flatMap(s => s.moves), subToolpaths: subs, warnings, cleared };
}

// ── Saving with the project ──────────────────────────────────────────────────

export function packModel(m) {
  if (!m) return null;
  // 16 bits a number: good to a few ten-thousandths of an inch on a foot-wide model.
  const { pos, ...rest } = m, q = new Uint16Array(pos.length), lo = [-m.w / 2, -m.l / 2, -m.h], size = [m.w, m.l, m.h];
  for (let i = 0; i < pos.length; i++) { const a = i % 3; q[i] = size[a] > 0 ? Math.round(Math.min(1, Math.max(0, (pos[i] - lo[a]) / size[a])) * 65535) : 0; }
  const u = new Uint8Array(q.buffer);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return { ...rest, data: btoa(s) };
}

export function unpackModel(m) {
  if (!m?.data) return null;
  try {
    const s = atob(m.data), u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    const { data, ...rest } = m;
    const q = new Uint16Array(u.buffer), pos = new Float32Array(q.length), lo = [-m.w / 2, -m.l / 2, -m.h], size = [m.w, m.l, m.h];
    for (let i = 0; i < q.length; i++) { const a = i % 3; pos[i] = lo[a] + q[i] / 65535 * size[a]; }
    return { ...rest, pos };
  } catch { return null; }
}

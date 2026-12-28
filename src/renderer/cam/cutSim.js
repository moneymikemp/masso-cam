// Material removal simulator behind Cut Preview.
//
// The wood is a grid of cut depths. Each move carves the exact shape its cutter
// sweeps out (worked out per cell, not stamped in steps, so 5° walls come out
// true). Rapids are carved too, and any wood they hit is flagged.

import { reliefBits } from './relief';

const FLAG_DEPTH = 0.2; // mm of wood a rapid may graze before it is flagged

/** Cutter shape: { R, tan, tipR, ball }. tan = 0 is a straight tool. */
export function makeCutter({ R, tan = 0, tipR = 0, ball = false }) {
  const spec = { R, tan, tipR, ball }; // enough to make it again in a worker
  const a = Math.atan(tan), cos = Math.cos(a), sin = Math.sin(a);
  const te = ball && tan > 0 ? tipR * (1 - sin) / cos : tipR; // taper line's radius at the tip
  const roundTo = ball ? (tan > 0 ? tipR * cos : R) : 0;       // where the round part ends
  const br = tan > 0 ? tipR : R;
  return {
    spec, R, tan, tipR, te, br, roundTo, flatR: ball ? 0 : tan > 0 ? tipR : R, ball,
    // Height of the cutter's surface above its tip, e away from the axis.
    height: e => (e < roundTo || (ball && tan === 0) ? br - Math.sqrt(Math.max(0, br * br - e * e)) : tan > 0 ? Math.max(0, (e - te) / tan) : 0),
    // Widest the cutter is when buried d deep.
    reach: d => (tan > 0 ? Math.min(R, Math.max(te + d * tan, roundTo && d < br ? Math.sqrt(Math.max(0, 2 * br * d - d * d)) : 0)) : R),
  };
}

// Which cutter an operation (or one pass of a tapered one) uses.
export function cutterFor(op, sub, tools = []) {
  const p = op.params || {};
  const rad = deg => Math.tan(deg * Math.PI / 180);
  if (op.type === 'stlraster') return reliefBits(op, tools)[{ Finish: 'finish', 'Cut Out': 'cut' }[sub?.name] || 'rough'].cutter;
  if (sub && sub.name !== 'V-Bit') {
    const pass = { 'Taper Contour': 'taperContour', 'Taper Cleanup': 'taperCleanup', 'Detail Endmill': 'detailEndmill', 'Bulk Endmill': 'bulkEndmill' }[sub.name];
    const v = p.passes?.[pass];
    if (v && /taper/i.test(pass)) {
      const tan = rad(Math.max(0.5, (v.angle || 10) / 2)), tipR = (v.tipDia ?? 0.5) / 2;
      return makeCutter({ R: v.bitDia > 0 ? v.bitDia / 2 : tipR + 1000 * tan, tan, tipR, ball: v.ballTip !== false && tipR > 0 });
    }
    const e = v || (p.passes?.bulkEndmill?.enabled !== false ? p.passes?.bulkEndmill : p.passes?.detailEndmill) || {};
    return makeCutter({ R: (e.diameter || (pass === 'detailEndmill' ? 1.5875 : 6.35)) / 2 });
  }
  const tool = tools.find(t => String(t.id) === String(op.toolId));
  const R = (tool?.diameter || p.toolDiameter || 6.35) / 2;
  if (op.type === 'vcarve5' || op.type === 'cornerlift') return makeCutter({ R, tan: rad(p.halfAngle ?? 15), tipR: (p.tipDiameter ?? 0) / 2 });
  if (op.type === 'chamfer') return makeCutter({ R, tan: rad(90 - (p.chamferAngle || 45)) });
  if (tool?.type === 'ball') return makeCutter({ R, ball: true });
  if (tool?.type === 'tapered' && tool.taperAngle > 0) return makeCutter({ R, tan: rad(tool.taperAngle), tipR: (tool.tipDiameter || 0) / 2, ball: tool.taperAngle < 10 && tool.tipDiameter > 0 });
  return makeCutter({ R });
}

/** Everything to cut, in order: [{ name, op, cutter, moves: [{x,y,z,rapid}] }] */
export function previewPasses(operations, tools) {
  const out = [];
  for (const op of operations) {
    const tp = op.toolpath;
    if (!op.enabled || op.type === 'plasma' || !tp?.moves?.length) continue;
    const parts = tp.subToolpaths?.length ? tp.subToolpaths.map(s => ({ name: `${op.name}: ${s.name}`, sub: s, moves: s.moves })) : [{ name: op.name, sub: null, moves: tp.moves }];
    for (const part of parts) {
      const moves = [];
      let x = null, y = null, z = null;
      for (const m of part.moves) {
        x = m.x ?? x; y = m.y ?? y; z = m.z ?? z;
        if (x != null && y != null && z != null && m.type !== 'dwell') moves.push({ x, y, z, rapid: m.type === 'rapid' });
      }
      if (moves.length > 1) out.push({ name: part.name, op, cutter: cutterFor(op, part.sub, tools), moves });
    }
  }
  return out;
}

/** view: { x0, y0, res, W, H }; row 0 is the lowest Y. topZ: wood surface. */
export function createSim({ x0, y0, res, W, H }, topZ, stock) {
  const depth = new Float32Array(W * H), hit = new Uint8Array(W * H);
  const hits = []; // { x, y, z, deep } one per offending rapid
  // The least a cutter's surface is above its tip, by distance squared in cells:
  // tells at a glance when a cell is already cut deeper than this move can reach.
  const lows = new Map(), per = 1 / (res * res);
  const lowOf = c => {
    let t = lows.get(c);
    if (!t) {
      const n = Math.min(250000, Math.ceil(Math.min(c.R, 1000) ** 2 * per) + 2);
      t = new Float32Array(n);
      for (let k = 0; k < n; k++) t[k] = c.height(Math.min(c.R, Math.sqrt(k / per))) - 1e-4;
      lows.set(c, t);
    }
    return t;
  };

  function carve(a, b, c, rapid) {
    const da = topZ - a.z, db = topZ - b.z, deepest = Math.max(da, db);
    if (deepest <= 0) return;
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const piece = Math.max(4, c.R < 100 ? c.R * 2 : 4);
    if (L > piece * 1.5) {
      const n = Math.ceil(L / piece);
      let p = a;
      for (let i = 1; i <= n; i++) { const t = i / n, q = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }; carve(p, q, c, rapid); p = q; }
      return;
    }
    const r = c.reach(deepest);
    const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x) - r - x0) / res)), i1 = Math.min(W - 1, Math.floor((Math.max(a.x, b.x) + r - x0) / res));
    const j0 = Math.max(0, Math.ceil((Math.min(a.y, b.y) - r - y0) / res)), j1 = Math.min(H - 1, Math.floor((Math.max(a.y, b.y) + r - y0) / res));
    if (i0 > i1 || j0 > j1) return;
    const ux = L > 1e-9 ? (b.x - a.x) / L : 1, uy = L > 1e-9 ? (b.y - a.y) / L : 0;
    const m = L > 1e-9 ? (db - da) / L : 0, level = Math.abs(m) < 1e-9;
    const base = L > 1e-9 ? da : deepest;
    const k = Math.max(-0.9999, Math.min(0.9999, m * c.tan)), lean = c.tan > 0 ? k / Math.sqrt(1 - k * k) : 0;
    const wide = c.tan > 0 ? c.flatR : c.R, r2 = r * r + 1e-9, edge = Math.max(0, r - res * 1.5) ** 2;
    let worst = 0, wx = 0, wy = 0;
    const low = lowOf(c), most = low.length - 1;
    const flag = rapid && !(L < 1e-6 && b.z >= a.z); // lifting straight out of a cut can't hit anything new
    for (let j = j0; j <= j1; j++) {
      const py = y0 + j * res - a.y;
      for (let i = i0; i <= i1; i++) {
        const px = x0 + i * res - a.x;
        const s0 = px * ux + py * uy, p = Math.abs(px * uy - py * ux);
        if (p > r) continue;
        const q = j * W + i, past = s0 < 0 ? s0 : s0 > L ? s0 - L : 0, off = past * past + p * p;
        if (off > r2 || depth[q] >= deepest - low[Math.min(most, (off * per) | 0)]) continue;
        let best = -1;
        const at = s => {
          const t = s < 0 ? 0 : s > L ? L : s, e2 = (s0 - t) * (s0 - t) + p * p;
          if (e2 > r2) return;
          const d = base + m * t - c.height(Math.sqrt(e2));
          if (d > best) best = d;
        };
        at(s0);
        if (!level) {
          // On a slope the deepest contact is ahead of or behind the axis.
          if (c.tan > 0) at(s0 + p * lean);
          if (wide > p) at(s0 + Math.sign(m) * Math.sqrt(wide * wide - p * p));
          if (c.ball && c.roundTo > p) at(s0 + Math.sign(m) * Math.min(c.roundTo - p, c.br * Math.abs(m) / Math.sqrt(1 + m * m)));
        }
        if (best <= 0) continue;
        if (best > depth[q]) {
          // Skip the outermost ring of cells: grid rounding, not a real hit.
          if (flag && off < edge && best - depth[q] > FLAG_DEPTH) {
            const X = px + a.x, Y = py + a.y;
            if (!stock || (X > stock.x0 && X < stock.x1 && Y > stock.y0 && Y < stock.y1)) {
              hit[q] = 1;
              if (best - depth[q] > worst) { worst = best - depth[q]; wx = X; wy = Y; }
            }
          }
          depth[q] = best;
        }
      }
    }
    if (worst > 0) hits.push({ x: wx, y: wy, deep: worst });
  }

  return {
    x0, y0, res, W, H, topZ, depth, hit, hits, carve,
    snapshot: () => ({ depth: depth.slice(), hit: hit.slice(), hits: hits.slice() }),
    restore(s) { depth.set(s.depth); hit.set(s.hit); hits.length = 0; hits.push(...s.hits); },
  };
}

// Runs moves [from, to) of the whole list (passes laid end to end), giving the
// screen a turn every few milliseconds. stop() → true abandons it.
export async function runSim(sim, passes, from, to, { stop, onProgress, onPassEnd } = {}) {
  let n = 0, last = performance.now();
  for (let pi = 0; pi < passes.length; pi++) {
    const { moves, cutter } = passes[pi];
    for (let i = 0; i < moves.length; i++, n++) {
      if (n < from) continue;
      if (n >= to) return true;
      if (i > 0) {
        const had = sim.hits.length;
        sim.carve(moves[i - 1], moves[i], cutter, moves[i].rapid);
        // A long move is carved in pieces; report it once, at its worst.
        if (sim.hits.length > had + 1) sim.hits.push(sim.hits.splice(had).reduce((a, b) => (b.deep > a.deep ? b : a)));
      }
      if ((n & 63) === 0 && performance.now() - last > 30) {
        onProgress?.(n);
        await new Promise(r => setTimeout(r, 0));
        if (stop?.()) return false;
        last = performance.now();
      }
    }
    if (n > from) onPassEnd?.(n, pi);
  }
  return true;
}

// Checks every rapid in the job against the wood left at that moment.
export async function checkRapids(passes, topZ, stock, stop) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of passes) for (const m of p.moves) if (m.z < topZ) {
    const r = p.cutter.reach(topZ - m.z);
    x0 = Math.min(x0, m.x - r); x1 = Math.max(x1, m.x + r); y0 = Math.min(y0, m.y - r); y1 = Math.max(y1, m.y + r);
  }
  if (!isFinite(x0)) return [];
  const w = x1 - x0 + 2, h = y1 - y0 + 2, res = Math.max(0.1, Math.sqrt(w * h / 2.5e6));
  const sim = createSim({ x0: x0 - 1, y0: y0 - 1, res, W: Math.ceil(w / res), H: Math.ceil(h / res) }, topZ, stock);
  return (await runSim(sim, passes, 0, Infinity, { stop })) ? sim.hits : null;
}

// ── Inlay fit ────────────────────────────────────────────────────────────────

/**
 * Puts the simulated plug into the simulated pocket (same grid, plug already
 * turned back over). home = how far in the plug goes when clamped.
 * At any spot the plug can drop pocket depth + plug depth before it touches.
 */
export function inlayFit(pocket, plug, home, tan) {
  const n = pocket.depth.length, room = new Float32Array(n), seen = [];
  for (let i = 0; i < n; i++) {
    room[i] = pocket.depth[i] + plug.depth[i];
    if (pocket.depth[i] > 0.02 && room[i] < home + 5) seen.push(room[i]);
  }
  // Ignore a few stray cells: they are grid noise, not contact.
  seen.sort((a, b) => a - b);
  const dropsIn = seen.length ? Math.min(home, seen[Math.min(seen.length - 1, 5)]) : 0;
  return { room, dropsIn, proud: home - dropsIn, home, tan };
}
